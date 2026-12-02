// Свои LoRA: список из папки ComfyUI, загрузка файлом, скачивание по ссылке, встраивание в граф.
import { closeSync, createWriteStream, openSync, readSync, statSync } from 'node:fs'
import { link, mkdir, readdir, readFile, rm, stat, unlink } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { join, relative, sep } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { LoraFile, LoraUse } from '../../shared/types.ts'
import type { Workflow } from './pipelines.ts'
import { familyFromName, type FamilyStore } from './families.ts'
import { BadSafetensors, MAX_HEADER, baseFamily, metaFromHeader, metaFromSidecar, readHeader } from './safetensors.ts'
import type { LoraMeta } from './safetensors.ts'
import type { PipelineParam } from '../../shared/types.ts'

export const MAX_LORA_BYTES = 2 * 1024 * 1024 * 1024
export const MAX_LORAS = 6
export const FAMILY_RE = /^[a-z0-9_-]{1,40}$/
const EXT = '.safetensors'

export class BadLora extends Error {}

// ───── список ─────

const cache = new Map<string, { sig: string; meta: LoraMeta }>() // путь → (размер+время изменения) и прочитанное

async function metaOf(abs: string, sig: string): Promise<LoraMeta> {
  const hit = cache.get(abs)
  if (hit?.sig === sig) return hit.meta
  let meta: LoraMeta = { triggers: [], title: null, base: null }
  try {
    meta = metaFromHeader(await readHeader(abs))
  } catch { /* нет или битый заголовок — остаются пустые значения */ }
  try {
    const side = metaFromSidecar(JSON.parse(await readFile(abs.slice(0, -EXT.length) + '.metadata.json', 'utf8')))
    meta = { triggers: side.triggers?.length ? side.triggers : meta.triggers, title: side.title ?? meta.title, base: meta.base }
  } catch { /* парного файла нет */ }
  cache.set(abs, { sig, meta })
  return meta
}

const folderOf = (name: string) => (name.includes('/') ? name.split('/')[0]! : '')
/** Семейство без заголовка: папка, а в корне — догадка по имени файла ('' — ничего не говорит). */
const lastFamily = (name: string) => folderOf(name) || familyFromName(name) || ''

async function fileInfo(root: string, abs: string, fam?: FamilyStore): Promise<LoraFile> {
  const s = await stat(abs)
  const name = relative(root, abs).split(sep).join('/')
  const { base, ...meta } = await metaOf(abs, `${s.size}:${s.mtimeMs}`)
  // Порядок: ручной выбор > заголовок файла > папка > имя файла.
  const manual = fam?.get('lora', name)
  if (manual) return { name, family: manual, familySource: 'manual', bytes: s.size, ...meta }
  if (base) return { name, family: base, familySource: 'file', bytes: s.size, ...meta }
  const folder = folderOf(name)
  if (folder) return { name, family: folder, familySource: 'folder', bytes: s.size, ...meta }
  // В корне папки LoRA ничего не говорит о семействе — последняя догадка по имени файла.
  const byName = familyFromName(name)
  return byName ? { name, family: byName, familySource: 'name', bytes: s.size, ...meta } : { name, family: '', familySource: 'folder', bytes: s.size, ...meta }
}

/**
 * Семейство одной LoRA для проверки запроса, синхронно: undefined — файла нет. Заголовок читается только
 * если список его ещё не прочитал (кэш по размеру и времени), и только сам заголовок.
 */
export function familyOfSync(root: string, name: string, fam?: FamilyStore): string | undefined {
  const abs = join(root, ...name.split('/'))
  let s
  try {
    s = statSync(abs)
  } catch {
    return undefined
  }
  if (!s.isFile()) return undefined
  const manual = fam?.get('lora', name)
  if (manual) return manual
  const hit = cache.get(abs)
  if (hit?.sig === `${s.size}:${s.mtimeMs}`) return hit.meta.base ?? lastFamily(name)
  let base: string | null = null
  try {
    const fd = openSync(abs, 'r')
    try {
      const lenBuf = Buffer.alloc(8)
      readSync(fd, lenBuf, 0, 8, 0)
      const len = Number(lenBuf.readBigUInt64LE())
      if (len >= 2 && len <= MAX_HEADER && len <= s.size - 8) {
        const buf = Buffer.alloc(len)
        readSync(fd, buf, 0, len, 8)
        const h = JSON.parse(buf.toString('utf8'))
        base = baseFamily(h?.__metadata__ ?? {})
      }
    } finally {
      closeSync(fd)
    }
  } catch { /* битый заголовок — решает папка */ }
  return base ?? lastFamily(name)
}

const STALE_PART_MS = 24 * 3600_000

/** Недокачанный `.part` старше суток — след упавшего процесса: удаляем. Живая загрузка пишет в файл постоянно. */
async function dropStalePart(abs: string, now = Date.now()): Promise<void> {
  try {
    if (now - (await stat(abs)).mtimeMs > STALE_PART_MS) await rm(abs, { force: true })
  } catch { /* исчез сам */ }
}

export async function listLoras(root: string, family?: string, fam?: FamilyStore): Promise<LoraFile[]> {
  const out: LoraFile[] = []
  async function walk(dir: string) {
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return // папки нет — LoRA нет
    }
    for (const e of entries) {
      const abs = join(dir, e.name)
      if (e.name.startsWith('.')) {
        // Скрытое и недокачанное (.part) в список не идёт; брошенное дольше суток (упал процесс) — убираем.
        if (e.isFile() && e.name.endsWith('.part')) await dropStalePart(abs)
        continue
      }
      if (e.isDirectory()) await walk(abs)
      else if (e.isFile() && e.name.toLowerCase().endsWith(EXT)) out.push(await fileInfo(root, abs, fam))
    }
  }
  await walk(root)
  const all = out.sort((a, b) => a.name.localeCompare(b.name))
  return family === undefined ? all : all.filter((f) => f.family === family)
}

// ───── приём файла ─────

/** Безопасное имя файла: только последняя часть, без опасных символов, с расширением .safetensors. */
export function loraFileName(raw: string): string {
  const last = (raw.split(/[\\/]/).pop() ?? '').trim()
  if (!last.toLowerCase().endsWith(EXT)) throw new BadLora('Принимаются только файлы .safetensors (.ckpt и .pt могут выполнить код при загрузке).')
  const base = last.slice(0, -EXT.length).replace(/[^\p{L}\p{N}._ -]/gu, '_').replace(/^[.\s]+|[\s.]+$/g, '').slice(0, 100)
  if (!base) throw new BadLora('Пустое имя файла.')
  return base + EXT
}

function checkFamily(family: string) {
  if (!FAMILY_RE.test(family)) throw new BadLora('Семейство — латиница, цифры, «_» и «-», до 40 знаков (например qwen).')
}

/** Тело молчит дольше `ms` — обрываем загрузку (таймер сбрасывается с каждым куском). */
function idleGuard(ms: number, ctl: AbortController): Transform {
  let timer: NodeJS.Timeout | undefined
  const arm = () => { clearTimeout(timer); timer = setTimeout(() => ctl.abort(new BadLora(`Сайт молчит больше ${Math.round(ms / 1000)} с.`)), ms) }
  arm()
  return new Transform({
    transform(chunk, _e, cb) { arm(); cb(null, chunk) },
    flush(cb) { clearTimeout(timer); cb() },
    destroy(err, cb) { clearTimeout(timer); cb(err) },
  })
}

function limiter(limit: number): Transform {
  let seen = 0
  return new Transform({
    transform(chunk, _e, cb) {
      seen += chunk.length
      if (seen > limit) cb(new BadLora('LoRA больше 2 ГБ.'))
      else cb(null, chunk)
    },
  })
}

/** Проверить недокачанный файл как safetensors и положить на место; занятое имя получает -2, -3. */
async function settle(root: string, family: string, part: string, fileName: string, fam?: FamilyStore): Promise<LoraFile> {
  try {
    await readHeader(part)
  } catch (e) {
    await rm(part, { force: true })
    if (e instanceof BadSafetensors) throw new BadLora(e.message)
    throw e
  }
  const dir = join(root, family)
  const base = fileName.slice(0, -EXT.length)
  let final = fileName
  // link не затирает занятое имя (EEXIST), в отличие от exists()+rename: две одновременные загрузки одного имени
  // получат разные файлы. Файл появляется в списке уже целым: жёсткая ссылка внутри одной папки.
  for (let n = 2; ; n++) {
    try { await link(part, join(dir, final)); break } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      final = `${base}-${n}${EXT}`
    }
  }
  await unlink(part)
  // Человек выбрал семейство явно: если заголовок файла говорит другое, побеждает выбор.
  const info = await fileInfo(root, join(dir, final), fam)
  if (fam && info.family !== family) {
    fam.set('lora', info.name, family)
    return fileInfo(root, join(dir, final), fam)
  }
  return info
}

/** Загрузка файлом: поток → `.part` в папке семейства → проверка заголовка → на место. */
export async function storeLora(root: string, family: string, rawName: string, source: Readable, fam?: FamilyStore): Promise<LoraFile> {
  checkFamily(family)
  const fileName = loraFileName(rawName)
  await mkdir(join(root, family), { recursive: true })
  const part = join(root, family, `.upload-${randomUUID()}.part`)
  try {
    await pipeline(source, limiter(MAX_LORA_BYTES), createWriteStream(part, { flags: 'wx' }))
  } catch (e) {
    await rm(part, { force: true })
    if (e instanceof BadLora) throw e
    throw new BadLora('Загрузка оборвалась.')
  }
  return settle(root, family, part, fileName, fam)
}

// ───── скачивание по ссылке ─────

const hostIs = (h: string, ...names: string[]) => names.some((n) => h === n || h.endsWith('.' + n))

/** Разрешённая стартовая ссылка; иначе текст ошибки. Ничего, кроме Hugging Face и Civitai. */
export function checkFetchUrl(raw: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new BadLora('Ссылка не разобрана.') }
  if (u.protocol !== 'https:' || u.username || u.password) throw new BadLora('Нужна ссылка https без логина.')
  if (u.hostname === 'huggingface.co' && /^\/[^/]+\/[^/]+\/resolve\/.+/.test(u.pathname)) return u
  if (u.hostname === 'civitai.com' && /^\/api\/download\/models\/\d+\/?$/.test(u.pathname)) return u
  throw new BadLora('Принимаются ссылки вида https://huggingface.co/<автор>/<репо>/resolve/… и https://civitai.com/api/download/models/<номер>.')
}

/** Куда можно перейти по переадресации: CDN этих двух сайтов. */
function redirectAllowed(from: URL, to: URL): boolean {
  if (to.protocol !== 'https:') return false
  if (hostIs(to.hostname, 'huggingface.co', 'hf.co')) return from.hostname.endsWith('huggingface.co') || hostIs(from.hostname, 'hf.co')
  if (hostIs(to.hostname, 'civitai.com')) return hostIs(from.hostname, 'civitai.com')
  // Civitai отдаёт файлы из хранилища Cloudflare R2; разрешено только как следующий шаг после civitai.com
  if (hostIs(to.hostname, 'r2.cloudflarestorage.com')) return hostIs(from.hostname, 'civitai.com')
  return false
}

function nameFromHeaders(res: Response, url: URL): string {
  const cd = res.headers.get('content-disposition') ?? ''
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd)
  const plain = /filename="?([^";]+)"?/i.exec(cd)
  let raw = star ? decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, '')) : plain?.[1]
  if (!raw) {
    raw = decodeURIComponent(url.pathname.split('/').filter(Boolean).pop() ?? '')
    if (url.hostname === 'civitai.com') raw = `civitai-${raw}${EXT}`
  }
  return raw
}

const pending = new Set<Promise<void>>()
/** Дождаться всех фоновых скачиваний — нужно тестам. */
export const waitDownloads = () => Promise.allSettled([...pending]).then(() => undefined)

export interface FetchOpts {
  fetchFn?: typeof fetch
  families?: FamilyStore // ручной выбор семейства: скачанной LoRA он ставится, если заголовок говорит другое
  token?: string // CIVITAI_TOKEN: уходит только на civitai.com и никуда не пишется
  connectMs?: number // срок на соединение и заголовки (по умолчанию 30 с); на тело он не действует
  idleMs?: number // тело: сколько можно молчать без байтов (по умолчанию 60 с)
  log?: (m: string) => void
}

/**
 * Скачивание. Заголовки получаем сразу (ошибка ссылки видна в ответе), тело качается в фоне в `.part`.
 * Возвращает имя будущего файла; в списке он появится, когда скачается и пройдёт проверку.
 */
export async function startFetch(root: string, family: string, rawUrl: string, opts: FetchOpts = {}): Promise<{ name: string }> {
  checkFamily(family)
  const fetchFn = opts.fetchFn ?? fetch
  const log = opts.log ?? ((m: string) => console.warn(m))
  let url = checkFetchUrl(rawUrl)
  let res: Response | undefined
  for (let hop = 0; hop < 6; hop++) {
    const headers: Record<string, string> = {}
    if (opts.token && url.hostname === 'civitai.com') headers.authorization = `Bearer ${opts.token}`
    // Срок — только до заголовков: AbortSignal.timeout рвал и поток тела, и всё, что качалось дольше 30 с, не доходило.
    const ctl = new AbortController()
    const timer = setTimeout(() => ctl.abort(), opts.connectMs ?? 30_000)
    res = await fetchFn(url, { redirect: 'manual', headers, signal: ctl.signal }).catch(() => undefined)
    clearTimeout(timer)
    if (!res) throw new BadLora('Сайт не ответил.')
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      const next = new URL(res.headers.get('location')!, url)
      if (!redirectAllowed(url, next)) throw new BadLora(`Переадресация на «${next.hostname}» не разрешена.`)
      await res.body?.cancel()
      url = next
      continue
    }
    break
  }
  if (!res || (res.status >= 300 && res.status < 400)) throw new BadLora('Слишком много переадресаций.')
  if (res.status === 401 || res.status === 403) throw new BadLora('Сайт не пускает без входа: для Civitai задайте CIVITAI_TOKEN.')
  if (!res.ok || !res.body) throw new BadLora(`Сайт ответил ${res.status}.`)
  const fileName = loraFileName(nameFromHeaders(res, url))
  await mkdir(join(root, family), { recursive: true })
  const part = join(root, family, `.fetch-${randomUUID()}.part`)
  const body = Readable.fromWeb(res.body as never)
  const idle = new AbortController()
  const job = (async () => {
    try {
      await pipeline(body, idleGuard(opts.idleMs ?? 60_000, idle), limiter(MAX_LORA_BYTES), createWriteStream(part, { flags: 'wx' }), { signal: idle.signal })
      const file = await settle(root, family, part, fileName, opts.families)
      log(`LoRA скачана: ${file.name}`)
    } catch (e) {
      await rm(part, { force: true })
      log(`LoRA «${fileName}» не скачалась: ${e instanceof Error ? e.message : String(e)}`)
    }
  })()
  pending.add(job)
  void job.finally(() => pending.delete(job))
  return { name: `${family}/${fileName}` }
}

// ───── запрос ─────

/**
 * Ошибки поля `loras` запроса. `familyOf` — семейство файла или undefined, если файла нет (его даёт слой с диском,
 * `familyOfSync`). Без него семейство — по папке в имени.
 */
export function validateLoras(lora: { family: string } | undefined, loras: unknown, familyOf?: (name: string) => string | undefined): string[] {
  if (loras === undefined) return []
  if (!Array.isArray(loras)) return ['loras должен быть списком { name, strength }']
  if (loras.length === 0) return []
  if (!lora) return ['этот пайплайн не принимает свои LoRA']
  const errors: string[] = []
  if (loras.length > MAX_LORAS) errors.push(`LoRA не больше ${MAX_LORAS}, а их ${loras.length}`)
  for (const l of loras as LoraUse[]) {
    const name = l?.name
    if (typeof name !== 'string' || name.includes('..') || name.includes('\\') || name.startsWith('/') || !name.toLowerCase().endsWith(EXT)) {
      errors.push(`LoRA «${String(name)}»: нужен путь вида ${lora.family}/имя${EXT}`)
      continue
    }
    const fam = familyOf ? familyOf(name) : folderOf(name)
    if (fam === undefined) errors.push(`LoRA «${name}» не найдена`)
    else if (fam !== lora.family) errors.push(`LoRA «${name}» не из семейства «${lora.family}» этого пайплайна`)
    if (typeof l.strength !== 'number' || !Number.isFinite(l.strength) || l.strength < -2 || l.strength > 2) errors.push(`LoRA «${name}»: сила должна быть числом от -2 до 2`)
  }
  return errors
}

// ───── граф ─────

/**
 * Встроить цепочку загрузчиков LoRA после ноды с заголовком `afterTitle`: берём её выход MODEL (0),
 * ведём через загрузчики по порядку и всех, кто читал этот выход, переключаем на последний загрузчик.
 * Изменяет переданный граф (это копия шага). Пустой список — граф не трогаем.
 */
export function insertLoras(wf: Workflow, afterTitle: string, loras: LoraUse[]): void {
  if (loras.length === 0) return
  const after = Object.entries(wf).find(([, n]) => n._meta?.title === afterTitle)
  if (!after) throw new Error(`в графе нет ноды «${afterTitle}»`)
  const afterId = after[0]
  // Потребители выхода — до вставки: новые загрузчики сами читают этот выход и не должны попасть в переключение.
  const consumers: Array<[string, string]> = []
  for (const [id, node] of Object.entries(wf)) {
    for (const [input, v] of Object.entries(node.inputs)) if (Array.isArray(v) && String(v[0]) === afterId && v[1] === 0) consumers.push([id, input])
  }
  let prev = afterId
  loras.forEach((l, i) => {
    const id = `sepia_lora_${i + 1}`
    wf[id] = { class_type: 'LoraLoaderModelOnly', inputs: { model: [prev, 0], lora_name: l.name, strength_model: l.strength }, _meta: { title: `Своя LoRA ${i + 1}` } }
    prev = id
  })
  for (const [id, input] of consumers) wf[id]!.inputs[input] = [prev, 0]
}

/**
 * Проверка значения параметра `lora` для запроса: файл есть на диске, и его семейство — то, что нужно параметру
 * (`spec.family`). LoRA без известного семейства не подходит: в отличие от моделей, её слой встраивается в граф
 * и чужая по базе даёт мусор, а не ошибку.
 */
export function checkLoraValue(root: string, fam: FamilyStore | undefined, spec: PipelineParam, value: string, label: string): string | null {
  if (value.includes('..') || value.includes('\\') || value.startsWith('/') || !value.toLowerCase().endsWith(EXT)) return `${label}: нужен путь вида ${spec.family ?? 'семейство'}/имя${EXT}`
  const family = familyOfSync(root, value, fam)
  if (family === undefined) return `${label}: LoRA «${value}» не найдена`
  if (spec.family && family !== spec.family) return `${label}: LoRA «${value}» — семейство «${family || 'не указано'}», а нужно «${spec.family}»`
  return null
}
