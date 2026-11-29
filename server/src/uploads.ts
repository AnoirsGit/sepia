// Приём загрузок: одна картинка или zip с картинками. Каждая картинка — отдельный Upload.
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { unzipSync } from 'fflate'
import type { Upload } from '../../shared/types.ts'

export const MAX_IMAGES = 500
export const MAX_BYTES = 200 * 1024 * 1024 // одна загрузка целиком
const MAX_ENTRY_BYTES = 50 * 1024 * 1024 // одна картинка в архиве

const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'webp'])

export class BadUpload extends Error {}

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i < 0 ? '' : name.slice(i + 1).toLowerCase()
}

/** Из имени, которое прислал человек, оставляем только последнюю часть пути и безопасные символы. */
export function cleanOriginal(raw: string): string {
  const last = raw.split(/[\\/]/).pop() ?? ''
  const cleaned = last.replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^\.+/, '').slice(0, 120)
  return cleaned || 'file'
}

/** Имя на диске: случайное, расширение из белого списка. Из имени человека на диск не попадает ничего. */
function storedName(ext: string): string {
  return `${randomUUID()}.${ext}`
}

/** Запись архива берём, только если путь честный: без «..», без абсолютного пути, без служебных файлов. */
function safeEntry(name: string): boolean {
  if (name.endsWith('/') || name.startsWith('/') || name.includes('\\') || /^[a-zA-Z]:/.test(name)) return false
  const parts = name.split('/')
  if (parts.includes('..') || parts.includes('__MACOSX')) return false
  return !parts[parts.length - 1]!.startsWith('.')
}

async function save(dir: string, original: string, bytes: Uint8Array): Promise<Upload> {
  const name = storedName(extOf(original))
  await writeFile(join(dir, name), bytes)
  return { name, original, bytes: bytes.length, url: `/files/uploads/${name}` }
}

export async function storeUpload(dataDir: string, originalName: string, body: Uint8Array): Promise<Upload[]> {
  if (body.length === 0) throw new BadUpload('Файл пустой.')
  if (body.length > MAX_BYTES) throw new BadUpload('Файл слишком большой: больше 200 МБ.')
  const dir = join(dataDir, 'uploads')
  await mkdir(dir, { recursive: true })
  const original = cleanOriginal(originalName)
  const ext = extOf(original)

  if (IMAGE_EXT.has(ext)) return [await save(dir, original, body)]
  if (ext !== 'zip') throw new BadUpload('Нужна картинка (png, jpg, webp) или zip с картинками.')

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
  const out: Upload[] = []
  for (const entry of names) out.push(await save(dir, cleanOriginal(entry), entries[entry]!)) // имя записи — только как подпись
  return out
}
