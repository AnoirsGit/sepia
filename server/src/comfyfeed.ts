// Результаты, которые ComfyUI сделал сам (дизайн 02.12, решение 7): список медиафайлов корня `comfy` пачками
// и «что внутри» — модель, LoRA, сид и шаги из графа, который ComfyUI зашивает в сам файл. Своей таблицы нет.
// Пути идут только через guard (resolveIn/readablePath) и listDir из browse.ts: своих проверок «resolve + startsWith» тут нет.
import { execFile } from 'node:child_process'
import { open, stat } from 'node:fs/promises'
import { inflateSync } from 'node:zlib'
import type { ComfyBatch, ComfyMeta, ComfyResult, ComfyResultsPage } from '../../shared/types.ts'
import { fsItem } from './fsitems.ts'
import { listDir } from './browse.ts'
import { readablePath } from './guard.ts'
import { imageSize } from './imagesize.ts'
import type { Root } from './roots.ts'

export const BATCH_GAP_MS = 30_000
export const COMFY_ROOT = 'comfy'
const MAX_DEPTH = 6
const MAX_SCAN = 20_000 // сколько файлов вообще просматриваем за запрос: предохранитель от огромного output

/** Свои результаты sepia лежат в `sepia/` и `sepia-test/` — они уже в ленте прогонами, второй раз не показываем. */
export const isOwnFolder = (name: string): boolean => name.toLowerCase().startsWith('sepia')

interface Found { rel: string; folder: string; name: string; mtimeMs: number; size: number; kind: 'image' | 'video' }

/** Все медиафайлы корня рекурсивно (через listDir: guard, скрытое и ссылки наружу он уже отсеял), без папок `sepia*`. */
export async function scanComfy(root: Root): Promise<Found[]> {
  const out: Found[] = []
  async function walk(rel: string, depth: number): Promise<void> {
    if (out.length >= MAX_SCAN) return
    const l = await listDir(root, rel, 'new')
    for (const e of l.entries) {
      if (e.kind === 'dir') {
        if (depth < MAX_DEPTH && !isOwnFolder(e.name)) await walk(rel ? `${rel}/${e.name}` : e.name, depth + 1)
      } else {
        out.push({ rel: rel ? `${rel}/${e.name}` : e.name, folder: rel, name: e.name, mtimeMs: Date.parse(e.mtime), size: e.size, kind: e.kind })
      }
    }
  }
  await walk('', 0)
  return out
}

/** Склеить файлы в пачки: одна папка, соседние по времени записи не дальше `gap` друг от друга. Чистая функция. */
export function groupBatches<T extends { folder: string; mtimeMs: number }>(files: T[], gap = BATCH_GAP_MS): Array<{ folder: string; at: number; items: T[] }> {
  const byFolder = new Map<string, T[]>()
  for (const f of files) (byFolder.get(f.folder) ?? byFolder.set(f.folder, []).get(f.folder)!).push(f)
  const batches: Array<{ folder: string; at: number; items: T[] }> = []
  for (const [folder, list] of byFolder) {
    list.sort((a, b) => b.mtimeMs - a.mtimeMs)
    let cur: T[] = []
    for (const f of list) {
      if (cur.length && cur[cur.length - 1]!.mtimeMs - f.mtimeMs > gap) { batches.push({ folder, at: cur[0]!.mtimeMs, items: cur }); cur = [] }
      cur.push(f)
    }
    if (cur.length) batches.push({ folder, at: cur[0]!.mtimeMs, items: cur })
  }
  return batches.sort((a, b) => b.at - a.at)
}

/** Размер картинки по первым байтам; не вышло — undefined (экрану он не обязателен). */
async function sizeOf(root: Root, rel: string): Promise<{ width: number; height: number } | undefined> {
  try {
    const h = await open(await readablePath(root.path, rel), 'r')
    try {
      const buf = Buffer.alloc(65_536)
      const { bytesRead } = await h.read(buf, 0, buf.length, 0)
      return imageSize(buf.subarray(0, bytesRead)) ?? undefined
    } finally { await h.close() }
  } catch { return undefined }
}

const q = (root: string, path: string) => new URLSearchParams({ root, path }).toString()

/** Курсор страницы: «мс|путь». Одних мс мало: у файлов из разных папок mtime бывает ровно одинаковым, и строгое `<` теряло их навсегда. */
export function parseCursor(raw: string): { ms: number; rel: string | null } | null {
  const i = raw.indexOf('|')
  const ms = Number(i < 0 ? raw : raw.slice(0, i))
  if (!Number.isFinite(ms) || raw.trim() === '') return null
  return { ms, rel: i < 0 ? null : raw.slice(i + 1) }
}

/**
 * Страница ленты: до `limit` файлов старше `before` (мс), потом доберём файлы той же папки, что идут с разрывом ≤ 30 с,
 * чтобы пачка не рвалась на границе страниц. `next` — курсор для следующей страницы.
 */
export async function comfyPage(root: Root, limit: number, before: { ms: number; rel: string | null } | null): Promise<ComfyResultsPage> {
  let all: Found[]
  try {
    all = await scanComfy(root)
  } catch {
    return { available: false, batches: [], next: null } // корня на диске нет
  }
  all.sort((a, b) => b.mtimeMs - a.mtimeMs || a.rel.localeCompare(b.rel))
  const older = before === null ? all : all.filter((f) => f.mtimeMs < before.ms || (before.rel !== null && f.mtimeMs === before.ms && f.rel.localeCompare(before.rel) > 0))
  let take = older.slice(0, limit)
  const last = take[take.length - 1]
  if (last && older.length > take.length) {
    // Хвост пачки: те же папка и разрыв ≤ gap от последнего взятого, — пока цепочка не оборвётся.
    let edge = last.mtimeMs
    for (const f of older.slice(take.length)) {
      if (f.folder === last.folder && edge - f.mtimeMs <= BATCH_GAP_MS) { take.push(f); edge = f.mtimeMs } else if (edge - f.mtimeMs > BATCH_GAP_MS) break
    }
  }
  const more = older.length > take.length
  const sizes = new Map<string, { width: number; height: number } | undefined>()
  await Promise.all(take.filter((f) => f.kind === 'image').map(async (f) => { sizes.set(f.rel, await sizeOf(root, f.rel)) }))
  const batches: ComfyBatch[] = groupBatches(take).map((b) => ({
    id: `${root.id}:${b.folder}:${b.items[b.items.length - 1]!.mtimeMs}`,
    folder: b.folder,
    at: new Date(b.at).toISOString(),
    items: b.items.map((f): ComfyResult => ({
      fsItem: fsItem(root.id, f.rel), name: f.name, folder: f.folder, mtime: new Date(f.mtimeMs).toISOString(), size: f.size, kind: f.kind,
      ...(sizes.get(f.rel) ?? {}),
      thumb: `/fs/thumb?${q(root.id, f.rel)}&size=320`, file: `/fs/file?${q(root.id, f.rel)}`,
    })),
  }))
  return { available: true, batches, next: more ? `${take[take.length - 1]!.mtimeMs}|${take[take.length - 1]!.rel}` : null }
}

// ── PNG: текстовые блоки ────────────────────────────────────────────────────────────────────────

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const MAX_CHUNK = 16 * 1024 * 1024 // граф с картинкой-прицепом бывает большим, но не больше этого

export type ReadAt = (pos: number, len: number) => Promise<Buffer>

/** Разбор одного текстового блока в [ключ, значение]; не текстовый или битый — null. */
export function decodeTextChunk(type: string, data: Buffer): [string, string] | null {
  try {
    if (type === 'tEXt') {
      const z = data.indexOf(0)
      return z < 0 ? null : [data.subarray(0, z).toString('latin1'), data.subarray(z + 1).toString('latin1')]
    }
    if (type === 'zTXt') {
      const z = data.indexOf(0)
      return z < 0 ? null : [data.subarray(0, z).toString('latin1'), inflateSync(data.subarray(z + 2)).toString('utf8')]
    }
    if (type === 'iTXt') {
      const z = data.indexOf(0)
      if (z < 0) return null
      const compressed = data[z + 1] === 1
      let p = z + 3 // после флагов: сжатие и метод
      p = data.indexOf(0, p) + 1 // язык
      p = data.indexOf(0, p) + 1 // переведённый ключ
      if (p <= 0) return null
      const body = data.subarray(p)
      return [data.subarray(0, z).toString('utf8'), (compressed ? inflateSync(body) : body).toString('utf8')]
    }
  } catch { /* битый блок пропускаем */ }
  return null
}

/**
 * Текстовые блоки PNG по порядку. Читает блок за блоком через `readAt` и перескакивает чужие, так что файл целиком
 * в память не идёт. Не PNG — пустой объект. Останавливается на IEND.
 */
export async function readPngText(readAt: ReadAt, fileSize: number): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  if (fileSize < 12 || !(await readAt(0, 8)).equals(PNG_SIG)) return out
  let pos = 8
  while (pos + 12 <= fileSize) {
    const head = await readAt(pos, 8)
    if (head.length < 8) break
    const len = head.readUInt32BE(0)
    const type = head.toString('latin1', 4, 8)
    if (type === 'IEND') break
    if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      if (len > MAX_CHUNK) { pos += 12 + len; continue }
      const kv = decodeTextChunk(type, await readAt(pos + 8, len))
      if (kv && !(kv[0] in out)) out[kv[0]] = kv[1]
    }
    pos += 12 + len // длина, тип, данные, CRC
  }
  return out
}

// ── Граф → нужные поля ──────────────────────────────────────────────────────────────────────────

type Node = { class_type?: unknown; inputs?: Record<string, unknown> }
const isNodes = (g: unknown): g is Record<string, Node> =>
  typeof g === 'object' && g !== null && !Array.isArray(g) && Object.values(g).some((n) => typeof n === 'object' && n !== null && 'class_type' in n)

/** Граф из текста: либо сам API-граф, либо обёртка с ключом `prompt`. Остальные ключи обёртки (extra_data…) не читаем. */
export function parseGraph(text: string | undefined): Record<string, Node> | null {
  if (!text) return null
  try {
    const v = JSON.parse(text) as unknown
    if (isNodes(v)) return v
    const inner = (v as { prompt?: unknown } | null)?.prompt
    return isNodes(inner) ? inner : null
  } catch { return null }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v && v.length <= 300 ? v : undefined)
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

/** Число из входа: прямое или по ссылке `[id, слот]` на ноду-источник (примитив, RandomNoise). Не глубже трёх переходов. */
function numberOf(g: Record<string, Node>, v: unknown, keys: string[], hops = 3): number | undefined {
  const n = num(v)
  if (n !== undefined) return n
  if (hops > 0 && Array.isArray(v) && typeof v[0] === 'string') {
    const inp = g[v[0]]?.inputs
    if (inp) for (const k of keys) { const r = numberOf(g, inp[k], keys, hops - 1); if (r !== undefined) return r }
  }
  return undefined
}

/**
 * Модель, LoRA, сид и шаги. Результат собирается с нуля из нескольких известных входов: всё остальное в графе
 * (в том числе чужие ключи вроде токенов comfy.org) до ответа не доходит вообще.
 */
export function extractMeta(text: string | undefined): ComfyMeta {
  const g = parseGraph(text)
  if (!g) return { hasGraph: false }
  const meta: ComfyMeta = { hasGraph: true }
  const loras: Array<{ name: string; strength?: number }> = []
  for (const node of Object.values(g)) {
    const cls = typeof node.class_type === 'string' ? node.class_type : ''
    const inp = node.inputs ?? {}
    if (/lora/i.test(cls)) {
      for (const [k, v] of Object.entries(inp)) {
        if (!/^lora(_name|_\d+)?$/i.test(k)) continue
        const name = str(v)
        if (!name || name.toLowerCase() === 'none') continue
        const strength = num(inp[k.replace(/name/i, 'strength')]) ?? num(inp.strength_model) ?? num(inp.strength)
        if (!loras.some((l) => l.name === name)) loras.push(strength === undefined ? { name } : { name, strength })
      }
    } else if (!meta.model && /(checkpoint|unet|diffusion).*loader|loader.*(checkpoint|unet)/i.test(cls)) {
      meta.model = str(inp.ckpt_name) ?? str(inp.unet_name) ?? str(inp.model_name)
    }
    if (/ksampler|samplercustom|randomnoise/i.test(cls)) {
      if (meta.seed === undefined) meta.seed = numberOf(g, inp.seed ?? inp.noise_seed, ['seed', 'noise_seed', 'value'])
      if (meta.steps === undefined && inp.steps !== undefined) meta.steps = numberOf(g, inp.steps, ['steps', 'value'])
    }
  }
  if (loras.length) meta.loras = loras
  for (const k of ['model', 'seed', 'steps'] as const) if (meta[k] === undefined) delete meta[k]
  return meta
}

function ffprobeTags(path: string): Promise<Record<string, string>> {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-show_entries', 'format_tags', '-of', 'json', path], { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 }, (err, out) => {
      if (err) return resolve({})
      try { resolve(((JSON.parse(out) as { format?: { tags?: Record<string, string> } }).format?.tags) ?? {}) } catch { resolve({}) }
    })
  })
}

/** «Что внутри» файла корня: PNG — блоки prompt/workflow, видео — тег comment (так пишет VHS). Читает только через guard. */
export async function comfyMeta(root: Root, rel: string): Promise<ComfyMeta> {
  const real = await readablePath(root.path, rel)
  if (/\.png$/i.test(real)) {
    const h = await open(real, 'r')
    try {
      const size = (await stat(real)).size
      const text = await readPngText(async (pos, len) => {
        const b = Buffer.alloc(len)
        const { bytesRead } = await h.read(b, 0, len, pos)
        return b.subarray(0, bytesRead)
      }, size)
      return extractMeta(text.prompt)
    } finally { await h.close() }
  }
  if (/\.(mp4|mov|webm|mkv|m4v)$/i.test(real)) {
    const t = await ffprobeTags(real)
    const raw = t.comment ?? t.COMMENT ?? t.prompt
    return extractMeta(raw)
  }
  return { hasGraph: false }
}
