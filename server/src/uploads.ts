// Приём загрузок: картинка, видео или zip с картинками. Каждая картинка и каждое видео — отдельный Upload.
// Видео не помещаем в память целиком: оно течёт из запроса прямо в файл.
import { brokenMessage, checkImageBytes } from './imagecheck.ts'
import { randomUUID } from 'node:crypto'
import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { Transform } from 'node:stream'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { unzipSync } from 'fflate'
import type { Upload } from '../../shared/types.ts'
import { openNew, readablePath } from './guard.ts'
import { imageSize } from './imagesize.ts'
import { probeVideo } from './probe.ts'

export const MAX_IMAGES = 500
export const MAX_BYTES = 200 * 1024 * 1024 // картинка или zip целиком
export const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024 // одно видео
const MAX_ENTRY_BYTES = 50 * 1024 * 1024 // одна картинка в архиве

export const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp'])
export const VIDEO_EXT = new Set(['mp4', 'mov', 'webm', 'mkv', 'm4v'])

export class BadUpload extends Error {}

/** Картинка или видео по расширению — тот же белый список, что у загрузок; всё прочее (zip, текст) — null. */
export function mediaKindOf(name: string): 'image' | 'video' | null {
  const e = extOf(name)
  return IMAGE_EXT.has(e) ? 'image' : VIDEO_EXT.has(e) ? 'video' : null
}

export function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

/** Из имени, которое прислал человек, оставляем только последнюю часть пути и безопасные символы. */
export function cleanOriginal(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = last.replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(0, 120)
  return cleaned || 'file'
}

/** Запись архива берём, только если путь честный: без «..», без абсолютного пути, без служебных файлов. */
function safeEntry(name: string): boolean {
  if (name.endsWith('/') || name.startsWith('/') || name.includes('\\') || /^[a-zA-Z]:/.test(name)) return false
  const parts = name.split('/')
  if (parts.includes('..') || parts.includes('__MACOSX')) return false
  return !parts[parts.length - 1]!.startsWith('.')
}

/** Имя на диске: случайное, расширение из белого списка. Из имени человека на диск не попадает ничего. */
const storedName = (ext: string) => `${randomUUID()}.${ext}`

/** Рядом с загрузкой кладём её запись: по ней имя у нас превращается обратно в исходное (для имён результатов).
 * Лежит в отдельной папке, чтобы не мешать самим файлам. Без базы: она нужна только прогонам. */
async function writeSidecar(dataDir: string, u: Upload): Promise<void> {
  const { handle } = await openNew(join(dataDir, 'uploads-meta'), `${u.name}.json`)
  try {
    await handle.writeFile(JSON.stringify(u))
  } finally {
    await handle.close()
  }
}

// Записи рядом с загрузками не меняются, поэтому прочитанное помним до конца процесса (находки; «нет записи» не помним).
const originals = new Map<string, string>()

export async function readOriginal(dataDir: string, name: string): Promise<string | undefined> {
  const key = `${dataDir}\0${name}`
  const known = originals.get(key)
  if (known !== undefined) return known
  try {
    const original = (JSON.parse(await readFile(await readablePath(join(dataDir, 'uploads-meta'), `${name}.json`), 'utf8')) as Upload).original
    originals.set(key, original)
    return original
  } catch {
    return undefined // нет записи — берём имя на диске
  }
}

/** Шаг 6б: целая ли картинка. Обрезанную ComfyUI «посчитал бы» и дал треть кадра; отказ — до записи на диск. */
async function ensureWhole(label: string, bytes: Uint8Array): Promise<void> {
  const reason = await checkImageBytes(bytes)
  if (reason) throw new BadUpload(`«${label}»: ${brokenMessage(reason)}.`)
}

async function saveImage(dir: string, original: string, bytes: Uint8Array): Promise<Upload> {
  const name = storedName(extOf(original))
  const { handle } = await openNew(dir, name) // wx: чужое имя не затрётся, симлинк на месте имени не пройдёт
  try {
    await handle.writeFile(bytes)
  } finally {
    await handle.close()
  }
  const size = imageSize(bytes)
  return { name, original, url: `/files/uploads/${name}`, kind: 'image', width: size?.width ?? null, height: size?.height ?? null, seconds: null, bytes: bytes.length }
}

/** Считает байты на лету и обрывает поток, когда их больше лимита. */
function limiter(limit: number, message: string): Transform {
  let seen = 0
  return new Transform({
    transform(chunk, _enc, cb) {
      seen += chunk.length
      if (seen > limit) cb(new BadUpload(message))
      else cb(null, chunk)
    },
  })
}

async function saveVideo(dir: string, original: string, source: Readable): Promise<Upload> {
  const name = storedName(extOf(original))
  const { handle, real: path } = await openNew(dir, name)
  try {
    await pipeline(source, limiter(MAX_VIDEO_BYTES, 'Видео слишком большое: больше 4 ГБ.'), handle.createWriteStream()) // закроет дескриптор сам
  } catch (e) {
    await rm(path, { force: true }) // только что созданный нами недописанный файл // оборванная загрузка или лимит: недописанный файл не оставляем
    if (e instanceof BadUpload) throw e
    throw new BadUpload('Загрузка оборвалась.')
  }
  const { size } = await stat(path)
  if (size === 0) {
    await rm(path, { force: true })
    throw new BadUpload('Файл пустой.')
  }
  const info = await probeVideo(path)
  return { name, original, url: `/files/uploads/${name}`, kind: 'video', ...info, bytes: size }
}

async function readLimited(source: Readable, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let seen = 0
  for await (const chunk of source) {
    seen += chunk.length
    if (seen > limit) throw new BadUpload('Файл слишком большой: больше 200 МБ.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function storeUploadFiles(dataDir: string, originalName: string, source: Readable): Promise<Upload[]> {
  const dir = join(dataDir, 'uploads')
  const original = cleanOriginal(originalName)
  const ext = extOf(original)

  if (VIDEO_EXT.has(ext)) return [await saveVideo(dir, original, source)]
  if (!IMAGE_EXT.has(ext) && ext !== 'zip') throw new BadUpload('Нужна картинка (png, jpg, webp), видео (mp4, mov, webm, mkv, m4v) или zip с картинками.')

  const body = await readLimited(source, MAX_BYTES)
  if (body.length === 0) throw new BadUpload('Файл пустой.')
  if (ext !== 'zip') { await ensureWhole(original, body); return [await saveImage(dir, original, body)] }

  let entries: Record<string, Uint8Array>
  try {
    // filter: до распаковки отбрасываем лишнее и слишком большое — «бомба» в архиве не раздуется в памяти.
    entries = unzipSync(body, {
      filter: (f) => safeEntry(f.name) && IMAGE_EXT.has(extOf(f.name)) && f.originalSize <= MAX_ENTRY_BYTES,
    })
  } catch {
    throw new BadUpload('Не получилось открыть архив: это точно zip?')
  }
  const names = Object.keys(entries).sort()
  if (names.length === 0) throw new BadUpload('В архиве нет картинок (png, jpg, webp).')
  if (names.length > MAX_IMAGES) throw new BadUpload(`В архиве больше ${MAX_IMAGES} картинок.`)
  for (const entry of names) await ensureWhole(entry, entries[entry]!) // сперва все: одна битая — отказ целиком, на диске ничего
  const out: Upload[] = []
  for (const entry of names) out.push(await saveImage(dir, cleanOriginal(entry), entries[entry]!)) // имя записи — только как подпись
  return out
}

export async function storeUpload(dataDir: string, originalName: string, source: Readable): Promise<Upload[]> {
  const uploads = await storeUploadFiles(dataDir, originalName, source)
  for (const u of uploads) await writeSidecar(dataDir, u)
  return uploads
}
