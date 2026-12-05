// Входы «с этого ПК» (шаг 1д): в items и в параметрах-файлах строка `fs:<корень>/<путь>`.
// При постановке каждый такой файл проверяется guard-ом и запоминается его размер и время правки; перед шагом
// сверяем снова: файл подменили — шаг падает честно, а не обрабатывает не то, что видел человек.
import { openAsBlob } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { FS_FOLDER_MAX, FS_ITEM_PREFIX } from '../../shared/types.ts'
import { brokenMessage, checkImageFile } from './imagecheck.ts'
import { GuardError, readablePath, resolveIn } from './guard.ts'
import type { Root } from './roots.ts'
import { mediaKindOf } from './uploads.ts'

export interface FsStamp {
  size: number
  mtime: number // мс, целое
}
export type FsMeta = Record<string, FsStamp>

export class FsItemError extends Error {}

export const isFsItem = (v: unknown): v is string => typeof v === 'string' && v.startsWith(FS_ITEM_PREFIX)

/** `fs:photos/летом/a.jpg` → { root: 'photos', path: 'летом/a.jpg' }. */
export function parseFsItem(s: string): { root: string; path: string } {
  const body = s.slice(FS_ITEM_PREFIX.length)
  const i = body.indexOf('/')
  if (i <= 0) throw new FsItemError(`«${s}»: нужен вид fs:<корень>/<путь>.`)
  return { root: body.slice(0, i), path: body.slice(i + 1) }
}

export const fsItem = (root: string, path: string) => `${FS_ITEM_PREFIX}${root}/${path}`

/** Подпись входа для имён результатов и ленты: последняя часть пути. */
export const fsBase = (item: string): string => basename(parseFsItem(item).path)

const rootOf = (roots: Root[], id: string): Root => {
  const r = roots.find((x) => x.id === id)
  if (!r) throw new FsItemError(`Нет корня «${id}».`)
  return r
}

const guarded = async <T>(item: string, fn: () => Promise<T>): Promise<T> => {
  try {
    return await fn()
  } catch (e) {
    if (e instanceof GuardError) throw new FsItemError(`«${item}»: ${e.message}`)
    throw e
  }
}

/** Файл со штампом. Не медиа из белого списка — отказ. */
async function stampOf(roots: Root[], item: string): Promise<{ stamp: FsStamp; isDir: boolean }> {
  const { root, path } = parseFsItem(item)
  const r = rootOf(roots, root)
  return guarded(item, async () => {
    const { real } = await resolveIn(r.path, path, 'read')
    const s = await stat(real)
    if (s.isDirectory()) return { stamp: { size: 0, mtime: Math.floor(s.mtimeMs) }, isDir: true }
    if (!mediaKindOf(real)) throw new FsItemError(`«${item}»: это не картинка и не видео (png, jpg, webp, mp4, mov, webm, mkv, m4v).`)
    // Шаг 6б: битая картинка не должна дойти до очереди (видео не проверяем — см. imagecheck.ts).
    if (mediaKindOf(real) === 'image') {
      const reason = await checkImageFile(real, s.size, s.mtimeMs)
      if (reason) throw new FsItemError(`«${item}»: ${brokenMessage(reason)}.`)
    }
    return { stamp: { size: s.size, mtime: Math.floor(s.mtimeMs) }, isDir: false }
  })
}

/**
 * Развернуть входы при постановке. Папка → её медиафайлы по имени (не глубже одного уровня, как архив), не больше
 * FS_FOLDER_MAX на папку. Остальное (имена загрузок, сиды) проходит как есть. Возвращает новый список и штампы.
 */
export async function expandFsItems(roots: Root[], items: Array<string | number>): Promise<{ items: Array<string | number>; meta: FsMeta }> {
  const out: Array<string | number> = []
  const meta: FsMeta = {}
  for (const it of items) {
    if (!isFsItem(it)) { out.push(it); continue }
    const { root, path } = parseFsItem(it)
    const { stamp, isDir } = await stampOf(roots, it)
    if (!isDir) { meta[it] = stamp; out.push(it); continue }
    const r = rootOf(roots, root)
    const names = await guarded(it, async () => (await readdir((await resolveIn(r.path, path, 'read')).real, { withFileTypes: true }))
      .filter((e) => e.isFile() && !e.name.startsWith('.') && mediaKindOf(e.name)).map((e) => e.name).sort((a, b) => a.localeCompare(b, 'ru', { numeric: true })))
    if (names.length === 0) throw new FsItemError(`В папке «${it}» нет картинок и видео.`)
    if (names.length > FS_FOLDER_MAX) throw new FsItemError(`В папке «${it}» больше ${FS_FOLDER_MAX} файлов. Выбери часть.`)
    for (const n of names) {
      const child = fsItem(root, path ? `${path}/${n}` : n)
      meta[child] = (await stampOf(roots, child)).stamp // через guard: ссылка наружу отвалится с понятной причиной
      out.push(child)
    }
  }
  return { items: out, meta }
}

/** Значения параметров-файлов с `fs:`: один файл, не папка. Дописывает штампы в meta. */
export async function stampParams(roots: Root[], values: string[], meta: FsMeta): Promise<void> {
  for (const v of values) {
    const { stamp, isDir } = await stampOf(roots, v)
    if (isDir) throw new FsItemError(`«${v}»: здесь нужен один файл, а не папка.`)
    meta[v] = stamp
  }
}

/** Сверка перед шагом: файл на месте и такой же, каким его видели при постановке. Нет штампа (старый прогон) — не сверяем. */
export async function openFsInput(roots: Root[], item: string, stamp: FsStamp | undefined): Promise<{ blob: Blob; size: number; real: string }> {
  const { root, path } = parseFsItem(item)
  const r = rootOf(roots, root)
  let real: string
  try {
    real = await readablePath(r.path, path)
  } catch (e) {
    if (e instanceof GuardError) throw new Error(`Файл «${fsBase(item)}» с этого ПК недоступен: ${e.message}`)
    throw e
  }
  const s = await stat(real)
  if (stamp && (s.size !== stamp.size || Math.floor(s.mtimeMs) !== stamp.mtime)) {
    throw new Error(`Файл «${fsBase(item)}» изменился с момента постановки (был ${stamp.size} байт, стал ${s.size}). Поставь прогон заново.`)
  }
  return { blob: await openAsBlob(real), size: s.size, real } // Blob поверх файла: байты идут с диска потоком, в память не читаются
}
