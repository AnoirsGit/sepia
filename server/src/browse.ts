// Проводник по корням (шаг 1д): список папки, создание папки, превью, свободное место.
// Каждый путь от человека идёт через guard.ts: здесь нет ни одной своей проверки «resolve + startsWith».
// Показываем только папки и медиафайлы из белого списка загрузок (uploads.ts); скрытое (с точки) не видно вовсе.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readdir, rename, rm, stat, statfs } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import type { Dirent } from 'node:fs'
import type { FsEntry, FsListing } from '../../shared/types.ts'
import { GuardError, mkdirIn, readablePath, resolveIn } from './guard.ts'
import type { Root } from './roots.ts'
import { mediaKindOf } from './uploads.ts'

export const FS_LIST_LIMIT = 1000
const MAX_DIR_DEPTH = 6

/** Свободное место на диске, где лежит корень; узнать не вышло — null (экран просто не покажет). */
export async function freeBytes(path: string): Promise<number | null> {
  try {
    const s = await statfs(path)
    return Number(s.bavail) * Number(s.bsize)
  } catch {
    return null
  }
}

/** Сколько медиафайлов лежит прямо в папке (без вложенных; ссылки не считаем — они могут вести наружу). */
async function mediaIn(real: string): Promise<number> {
  try {
    return (await readdir(real, { withFileTypes: true })).filter((e) => e.isFile() && !e.name.startsWith('.') && mediaKindOf(e.name)).length
  } catch {
    return 0
  }
}

const byName = (a: FsEntry, b: FsEntry) => a.name.localeCompare(b.name, 'ru', { numeric: true })

export async function listDir(root: Root, rel: string, sort: 'name' | 'new' = 'name'): Promise<FsListing> {
  let real: string
  try {
    real = (await resolveIn(root.path, rel, 'read')).real
  } catch (e) {
    // Корень результатов, в который ещё ничего не писали, на диске может не существовать: это пустой корень, а не ошибка.
    if (rel === '' && e instanceof GuardError && e.code === 'not_found') return { root: root.id, path: '', mode: root.mode, entries: [], truncated: false, freeBytes: null }
    throw e
  }
  const st = await stat(real)
  if (!st.isDirectory()) throw new GuardError('not_found', 'Это не папка.')
  const dirents: Dirent[] = (await readdir(real, { withFileTypes: true })).filter((e) => !e.name.startsWith('.'))
  const dirs: FsEntry[] = []
  const files: FsEntry[] = []
  for (const e of dirents) {
    let abs = join(real, e.name)
    let isDir = e.isDirectory()
    let isFile = e.isFile()
    if (e.isSymbolicLink()) {
      // Ссылка внутри папки: показываем, только если guard пускает (внутри корня); ведущую наружу молча прячем.
      try {
        abs = (await resolveIn(root.path, rel ? `${rel}/${e.name}` : e.name, 'read')).real
        const t = await stat(abs)
        isDir = t.isDirectory()
        isFile = t.isFile()
      } catch {
        continue
      }
    }
    if (isDir) {
      const s = await stat(abs).catch(() => null)
      if (s) dirs.push({ name: e.name, kind: 'dir', size: 0, mtime: s.mtime.toISOString(), media: await mediaIn(abs) })
    } else if (isFile) {
      const kind = mediaKindOf(e.name)
      if (!kind) continue
      const s = await stat(abs).catch(() => null)
      if (s) files.push({ name: e.name, kind, size: s.size, mtime: s.mtime.toISOString() })
    }
  }
  dirs.sort(byName)
  files.sort(sort === 'new' ? (a, b) => b.mtime.localeCompare(a.mtime) || byName(a, b) : byName)
  const all = [...dirs, ...files]
  return {
    root: root.id, path: rel, mode: root.mode,
    entries: all.slice(0, FS_LIST_LIMIT), truncated: all.length > FS_LIST_LIMIT,
    freeBytes: await freeBytes(real),
  }
}

/** Имя новой папки: части пути без символов, которых нет в именах файлов, не глубже шести. */
export function checkNewDir(rel: string): string | null {
  if (rel === '') return 'Нужно имя папки.'
  const parts = rel.split('/')
  if (parts.length > MAX_DIR_DEPTH) return `Папок вложено ${parts.length}, а можно не больше ${MAX_DIR_DEPTH}.`
  if (parts.some((p) => /[:*?"<>|]/.test(p))) return 'В названии папки есть символы, которых нет в именах файлов (: * ? " < > |).'
  if (parts.some((p) => p.length > 100)) return 'Название папки длиннее 100 символов.'
  return null
}

export async function makeDir(root: Root, rel: string): Promise<void> {
  const bad = checkNewDir(rel)
  if (bad) throw new GuardError('bad_path', bad)
  await mkdirIn(root.path, rel)
}

// ── Превью ──────────────────────────────────────────────────────────────────────────────────────

export const THUMB_SIZES = [96, 160, 320] as const
export type ThumbSize = (typeof THUMB_SIZES)[number]

const running = new Map<string, Promise<string>>() // тот же файл просят дважды — ffmpeg один раз
let active = 0
const waiters: Array<() => void> = []
const MAX_ACTIVE = 3 // не больше трёх ffmpeg одновременно: лента из сотни файлов не должна занять карту и процессор

async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (active >= MAX_ACTIVE) await new Promise<void>((r) => waiters.push(r))
  active++
  try {
    return await fn()
  } finally {
    active--
    waiters.shift()?.()
  }
}

function ffmpeg(args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { timeout: 30_000 }, (err, _out, stderr) => {
      if (err) reject(new Error(`ffmpeg: ${String(stderr || err.message).slice(0, 200)}`))
      else resolve()
    })
  })
}

/**
 * Путь к JPEG-превью. Кэш в data/thumbs, ключ — корень, путь, размер файла, время правки и размер превью:
 * файл заменили — ключ другой, старое превью просто не берётся. Файл читаем только через guard.
 */
export async function thumbFor(root: Root, rel: string, cacheDir: string, size: ThumbSize = 160): Promise<string> {
  const real = await readablePath(root.path, rel)
  const kind = mediaKindOf(real)
  if (!kind) throw new GuardError('not_found', 'Файла нет.')
  const s = await stat(real)
  const key = createHash('sha1').update(`${root.id}\0${rel}\0${s.size}\0${s.mtimeMs}\0${size}`).digest('hex')
  const out = join(cacheDir, `${key}.jpg`)
  if (existsSync(out)) return out
  const going = running.get(key)
  if (going) return going
  const job = slot(async () => {
    await mkdir(cacheDir, { recursive: true })
    const tmp = `${out}.${process.pid}.tmp.jpg`
    // Вписать в квадрат size×size, не увеличивая; чётные стороны — для mjpeg.
    const vf = `scale='min(${size},iw)':'min(${size},ih)':force_original_aspect_ratio=decrease,scale=trunc(iw/2)*2:trunc(ih/2)*2`
    try {
      if (kind === 'video') {
        // Кадр с полсекунды; у совсем короткого ролика такого кадра нет — тогда первый.
        await ffmpeg(['-ss', '0.5', '-i', real, '-frames:v', '1', '-vf', vf, '-q:v', '5', tmp]).catch(() => ffmpeg(['-i', real, '-frames:v', '1', '-vf', vf, '-q:v', '5', tmp]))
      } else {
        await ffmpeg(['-i', real, '-frames:v', '1', '-vf', vf, '-q:v', '5', tmp])
      }
      await rename(tmp, out)
    } catch (e) {
      await rm(tmp, { force: true })
      throw e
    }
    return out
  }).finally(() => running.delete(key))
  running.set(key, job)
  return job
}
