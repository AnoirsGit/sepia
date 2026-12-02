// Импорт своего графа ComfyUI: чистая часть (без сети и браузера). Вход — граф в API-формате, который
// ComfyUI сам собрал из UI-файла (ops/import-workflow.mjs); выход — граф с понятными заголовками
// и описание пайплайна. Чужого кода и новых нод не добавляем: только выкидываем лишнее и переименовываем.
import type { Pipeline, PipelineParam } from '../../shared/types.ts'
import { classify } from './influence.ts'
import type { Workflow } from './pipelines.ts'

type Node = Workflow[string]

export class ImportError extends Error {
  code: string
  extra: string[]
  constructor(message: string, code = 'ERR', extra: string[] = []) {
    super(message)
    this.code = code
    this.extra = extra
  }
}

/** Классы нод, которые сохраняют результат: из них выбирается один выход. */
export const OUTPUT_CLASSES = new Set(['SaveImage', 'VHS_VideoCombine', 'SaveVideo', 'SaveAnimatedWEBP'])
const VIDEO_OUTPUTS = new Set(['VHS_VideoCombine', 'SaveVideo'])
/** Ноды-«проходные»: картинка входит и выходит без изменений; выкидываем, соединяя вход с потребителями. */
const PASSTHROUGH: Record<string, string> = { 'easy cleanGpuUsed': 'anything', 'easy clearCacheAll': 'anything' }
const isLoraManager = (c: string) => /lora.*manager/i.test(c)
const SAMPLER_CLASSES = new Set(['KSampler', 'KSamplerAdvanced', 'SamplerCustom'])
const LORA_CLASSES = new Set(['LoraLoader', 'LoraLoaderModelOnly'])
const CONDITIONING_INPUTS = ['positive', 'negative', 'conditioning', 'conditioning_1', 'conditioning_to']

export const NEUTRAL = {
  positive: 'Professional photograph, natural light, sharp focus.',
  negative: 'blurry, low quality, watermark, text, logo.',
  face: 'Detailed natural face, sharp eyes, natural light.',
}

const isLink = (v: unknown): v is [string | number, number] => Array.isArray(v) && v.length === 2 && typeof v[1] === 'number'
const sameId = (a: unknown, b: string) => String(a) === b
const byId = (a: string, b: string) => (Number.isNaN(Number(a)) || Number.isNaN(Number(b)) ? a.localeCompare(b) : Number(a) - Number(b))
const label = (g: Workflow, id: string) => `${id} ${g[id]!.class_type}${g[id]!._meta?.title ? ` «${g[id]!._meta!.title}»` : ''}`
const clone = <T>(x: T): T => JSON.parse(JSON.stringify(x))

/** Все ноды выше по связям, включая саму. */
export function ancestors(g: Workflow, id: string): Set<string> {
  const seen = new Set<string>()
  const todo = [id]
  while (todo.length) {
    const cur = todo.pop()!
    if (seen.has(cur) || !g[cur]) continue
    seen.add(cur)
    for (const v of Object.values(g[cur]!.inputs)) if (isLink(v)) todo.push(String(v[0]))
  }
  return seen
}

/** Перенаправить все связи на выход `from` ноды `fromId` в `to`. */
function rewire(g: Workflow, fromId: string, to: (slot: number) => [string, number]) {
  for (const n of Object.values(g)) for (const [k, v] of Object.entries(n.inputs)) if (isLink(v) && sameId(v[0], fromId)) n.inputs[k] = to(v[1])
}

export interface CleanReport {
  output: string
  dropped: string[]
  passthrough: string[]
  loraManager: string[]
  merged: string[]
}

export interface CleanOptions {
  output?: string
  /** Файл LoRA для заглушки вместо LoRA Manager (сила 0): ComfyUI требует существующий файл. */
  loraName?: string
}

export function cleanGraph(input: Workflow, opts: CleanOptions = {}): { graph: Workflow; report: CleanReport } {
  const g = clone(input)
  const report: CleanReport = { output: '', dropped: [], passthrough: [], loraManager: [], merged: [] }

  for (const [id, n] of Object.entries(g)) {
    const inp = PASSTHROUGH[n.class_type]
    if (!inp) continue
    const src = n.inputs[inp]
    if (!isLink(src)) continue
    report.passthrough.push(label(g, id))
    rewire(g, id, () => [String(src[0]), src[1]])
    delete g[id]
  }

  const cands = Object.keys(g).filter((id) => OUTPUT_CLASSES.has(g[id]!.class_type)).sort(byId)
  if (!cands.length) throw new ImportError('В графе нет ноды сохранения (SaveImage, VHS_VideoCombine…): нечего брать результатом.', 'NO_OUTPUT')
  let out = opts.output
  if (out !== undefined && !cands.includes(out)) throw new ImportError(`Нода ${out} не годится выходом. Варианты: ${cands.map((c) => label(g, c)).join('; ')}`, 'BAD_OUTPUT', cands)
  if (out === undefined) {
    if (cands.length === 1) out = cands[0]
    else {
      // Главный — тот, чья цепочка содержит цепочки всех остальных (ушёл дальше всех по графу).
      const anc = new Map(cands.map((c) => [c, ancestors(g, c)]))
      out = cands.find((c) => cands.every((o) => o === c || [...anc.get(o)!].filter((x) => !cands.includes(x)).every((x) => anc.get(c)!.has(x))))
      if (!out) throw new ImportError(`Несколько сохранений, и главное не видно: ${cands.map((c) => label(g, c)).join('; ')}. Укажите --output <номер ноды>.`, 'MANY_OUTPUTS', cands)
    }
  }
  report.output = out
  const keep = ancestors(g, out)
  for (const id of Object.keys(g).sort(byId)) {
    if (!keep.has(id)) {
      report.dropped.push(label(g, id))
      delete g[id]
    }
  }

  // LoRA Manager → обычный LoraLoader с силой 0: сам менеджер ничего не даёт без его интерфейса.
  for (const id of Object.keys(g).sort(byId)) {
    const n = g[id]!
    if (!isLoraManager(n.class_type)) continue
    const used = Object.values(g).some((o) => Object.values(o.inputs).some((v) => isLink(v) && sameId(v[0], id) && v[1] >= 2))
    if (used) throw new ImportError(`Выход LoRA Manager ${label(g, id)} (слова-триггеры или список) где-то используется: так заменить его нельзя.`, 'LM_SLOTS')
    if (!opts.loraName) throw new ImportError('Нужен файл LoRA для заглушки (сила 0): не передан loraName.', 'NO_LORA_NAME')
    const loras = (n.inputs.loras as { __value__?: Array<{ active?: boolean }> } | undefined)?.__value__
    const active = Array.isArray(loras) ? loras.filter((l) => l?.active !== false).length : 0
    const clip = n.inputs.clip
    g[id] = {
      class_type: clip === undefined ? 'LoraLoaderModelOnly' : 'LoraLoader',
      inputs: clip === undefined
        ? { model: n.inputs.model, lora_name: opts.loraName, strength_model: 0 }
        : { model: n.inputs.model, clip, lora_name: opts.loraName, strength_model: 0, strength_clip: 0 },
      _meta: n._meta,
    }
    report.loraManager.push(`${label(g, id)}${active ? ` (были LoRA: ${active} — выкинуты, подключайте свои в sepia)` : ''}`)
  }

  // Одинаковые загрузчики (тот же класс и тот же файл) — в один: модель держим в памяти один раз.
  for (let changed = true; changed; ) {
    changed = false
    const seen = new Map<string, string>()
    for (const id of Object.keys(g).sort(byId)) {
      const n = g[id]!
      const loader = (!Object.values(n.inputs).some(isLink) && Object.entries(n.inputs).some(([k, v]) => k.endsWith('_name') && typeof v === 'string')) || LORA_CLASSES.has(n.class_type)
      if (!loader) continue
      const key = n.class_type + JSON.stringify(Object.entries(n.inputs).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, isLink(v) ? [String(v[0]), v[1]] : v]))
      const first = seen.get(key)
      if (!first) {
        seen.set(key, id)
        continue
      }
      const file = Object.entries(n.inputs).find(([k, v]) => k.endsWith('_name') && typeof v === 'string')?.[1]
      report.merged.push(`${n.class_type}${file ? ` ${file}` : ''}: ${id} слита с ${first}`)
      rewire(g, id, (slot) => [first, slot])
      delete g[id]
      changed = true
      break
    }
  }
  return { graph: g, report }
}

/** Найти CLIPTextEncode, из которого получено условие, идя вверх через промежуточные ноды условия. */
function findEncoder(g: Workflow, v: unknown, depth = 0): string | null {
  if (!isLink(v) || depth > 8) return null
  const id = String(v[0])
  const n = g[id]
  if (!n) return null
  if (/^CLIPTextEncode/.test(n.class_type)) return id
  for (const k of CONDITIONING_INPUTS) if (isLink(n.inputs[k])) return findEncoder(g, n.inputs[k], depth + 1)
  return null
}

/** Главный сэмплер: KSampler-подобный, ближайший ко входу; нет такого — первый FaceDetailer. */
export function mainSampler(g: Workflow): string | null {
  const ids = Object.keys(g).sort(byId)
  const pick = (pred: (n: Node) => boolean) => ids.filter((i) => pred(g[i]!)).sort((a, b) => ancestors(g, a).size - ancestors(g, b).size || byId(a, b))[0] ?? null
  return pick((n) => SAMPLER_CLASSES.has(n.class_type)) ?? pick((n) => n.class_type === 'FaceDetailer')
}

/** Заголовки, которые знает sepia: по классу и месту в графе. Остальные ноды — имя класса: чужой заголовок, даже латиницей, мог нести кусок промпта. */
export function assignTitles(input: Workflow): { graph: Workflow; renamed: string[] } {
  const g = clone(input)
  const want = new Map<string, string>()
  const ids = Object.keys(g).sort(byId)
  const main = mainSampler(g)
  const samplers = ids.filter((i) => SAMPLER_CLASSES.has(g[i]!.class_type) || g[i]!.class_type === 'FaceDetailer')
  for (const s of [main, ...samplers].filter((x): x is string => !!x)) {
    const n = g[s]!
    const isMain = s === main
    const face = n.class_type === 'FaceDetailer'
    if (!want.has(s)) want.set(s, face ? 'FaceDetailer' : 'KSampler')
    const pos = findEncoder(g, n.inputs.positive)
    const neg = findEncoder(g, n.inputs.negative)
    if (pos && !want.has(pos)) want.set(pos, isMain ? 'Positive' : face ? 'Face prompt' : 'Positive')
    if (neg && !want.has(neg)) want.set(neg, isMain ? 'Negative' : face ? 'Face negative' : 'Negative')
  }
  const byClass: Record<string, string> = {
    UNETLoader: 'Model', CheckpointLoaderSimple: 'Checkpoint', CLIPLoader: 'Text encoder', DualCLIPLoader: 'Text encoder', VAELoader: 'VAE',
    SAMLoader: 'SAM', UpscaleModelLoader: 'Upscale model', ImageScaleToTotalPixels: 'Work size',
    LoadImage: 'Input image', VHS_LoadVideo: 'Input video', LoadVideo: 'Input video',
    SaveImage: 'Save', VHS_VideoCombine: 'Save', SaveVideo: 'Save', SaveAnimatedWEBP: 'Save',
    LoraLoader: 'Style LoRA', LoraLoaderModelOnly: 'Style LoRA',
  }
  const used = new Set(want.values())
  const take = (base: string) => {
    let t = base
    for (let i = 2; used.has(t); i++) t = `${base} ${i}`
    used.add(t)
    return t
  }
  for (const id of ids) {
    const n = g[id]!
    if (want.has(id)) continue
    if (n.class_type === 'UltralyticsDetectorProvider') want.set(id, take(/face/i.test(String(n.inputs.model_name)) ? 'Face detector' : 'Detector'))
    else if (byClass[n.class_type]) want.set(id, take(byClass[n.class_type]!))
  }
  // Назначенные заранее (Positive и т.п.) зарезервированы; остальным — свой латинский заголовок или класс, без повторов.
  for (const id of ids) {
    if (want.has(id)) continue
    want.set(id, take(g[id]!.class_type))
  }
  const renamed: string[] = []
  for (const id of ids) {
    const n = g[id]!
    const t = want.get(id)!
    if (n._meta?.title !== t) renamed.push(`${id}: «${n._meta?.title ?? n.class_type}» → «${t}»`)
    n._meta = { ...(n._meta ?? {}), title: t }
  }
  return { graph: g, renamed }
}

export interface SanitizeReport {
  prompts: string[]
  files: string[]
  blanked: string[] // строковые входы, чьё значение стёрто (только «нода.вход», без значений)
  untouched: string[] // строковые входы, оставленные как есть (только «нода.вход», без значений): их стоит просмотреть глазами
}

/**
 * Строковые входы, значение которых — выбор из списка или имя файла модели, а не свободный текст. Используется, когда
 * object_info ComfyUI недоступен; с ним решает структура (список вариантов — оставить, STRING — стереть).
 * Каждое слово здесь — перечисление: имя файла модели в загрузчике или режим из закрытого списка.
 */
export const KEEP_STRING_INPUTS = new Set([
  'ckpt_name', 'unet_name', 'clip_name', 'clip_name1', 'clip_name2', 'clip_name3', 'clip_name4', 'vae_name', 'model_name',
  'control_net_name', 'upscale_model_name', 'style_model_name', 'gligen_name', // файлы моделей в загрузчиках
  'sampler_name', 'scheduler', 'type', 'device', 'weight_dtype', 'upscale_method', 'format', 'codec', 'crop',
  'interpolation', 'sort_method', 'combine', 'mode', 'method', // режимы из закрытого списка
])

/** Входы кодировщиков, которые тянутся по связи не за текстом, а за моделью. */
const NON_TEXT_LINKS = new Set(['clip'])

export interface SanitizeOptions {
  /** `GET /object_info` ComfyUI: по нему «список вариантов» отличается от свободного STRING. */
  objectInfo?: Record<string, any> | null
  /** Настоящий файл LoRA-заглушки: подставляется вместо lora_name, чтобы имена личных LoRA не остались в графе. */
  loraName?: string
}

/** Описание входа в object_info: undefined, если класса или входа нет. */
function inputSpec(info: Record<string, any> | null | undefined, cls: string, key: string): unknown {
  const i = info?.[cls]?.input
  return i?.required?.[key] ?? i?.optional?.[key]
}

/** Личное из графа: ВСЕ строки, кроме перечислений и имён моделей, сиды, имена файлов; префикс результата — sepia/<id>. */
export function sanitizeGraph(input: Workflow, id: string, opts: SanitizeOptions = {}): { graph: Workflow; report: SanitizeReport } {
  const g = clone(input)
  const report: SanitizeReport = { prompts: [], files: [], blanked: [], untouched: [] }
  const titleOf = (nid: string) => g[nid]!._meta?.title ?? ''
  const where = (nid: string, k: string) => `${nid} «${titleOf(nid)}».${k}`
  const neutralFor = (title: string) => (/negative/i.test(title) ? NEUTRAL.negative : /face/i.test(title) ? NEUTRAL.face : NEUTRAL.positive)

  // Откуда текст приходит в кодировщики по связи (PrimitiveStringMultiline, StringConcatenate …): их строки — тоже промпт.
  const feeds = new Map<string, string>() // нода-источник → заголовок кодировщика, у которого берём роль
  for (const [nid, n] of Object.entries(g)) {
    if (!/encode/i.test(n.class_type)) continue
    for (const [k, v] of Object.entries(n.inputs)) {
      if (!isLink(v) || NON_TEXT_LINKS.has(k)) continue
      for (const a of ancestors(g, String(v[0]))) if (!feeds.has(a) && !/encode|loader/i.test(g[a]!.class_type)) feeds.set(a, titleOf(nid))
    }
  }

  const keeps = (cls: string, k: string): boolean => {
    const spec = inputSpec(opts.objectInfo, cls, k)
    if (Array.isArray(spec)) {
      const t = spec[0]
      if (Array.isArray(t) || t === 'COMBO') return true // список вариантов — не свободный текст
      return false // STRING и прочее
    }
    return KEEP_STRING_INPUTS.has(k)
  }

  for (const [nid, n] of Object.entries(g)) {
    const title = titleOf(nid)
    const isEnc = /encode/i.test(n.class_type)
    for (const [k, v] of Object.entries(n.inputs)) {
      if (typeof v !== 'string') continue
      if (n.class_type === 'LoadImage' && k === 'image') {
        if (v !== 'input.png') report.files.push(`${nid} «${title}»: файл картинки → input.png`)
        n.inputs[k] = 'input.png'
      } else if ((n.class_type === 'VHS_LoadVideo' || n.class_type === 'LoadVideo') && k === 'video') {
        report.files.push(`${nid} «${title}»: файл видео → input.mp4`)
        n.inputs[k] = 'input.mp4'
      } else if (k === 'filename_prefix' && OUTPUT_CLASSES.has(n.class_type)) {
        n.inputs[k] = `sepia/${id}`
      } else if (k === 'lora_name') {
        if (opts.loraName) {
          if (v !== opts.loraName) report.files.push(`${nid} «${title}»: файл LoRA → заглушка`)
          n.inputs[k] = opts.loraName
        } else report.untouched.push(where(nid, k)) // заглушки нет: имя оставлено, пользователь решает сам
      } else if (isEnc || feeds.has(nid)) {
        if (keeps(n.class_type, k)) { report.untouched.push(where(nid, k)); continue }
        const neutral = neutralFor(isEnc ? title : feeds.get(nid)!)
        if (v !== '') report.prompts.push(`${nid} «${title}».${k}: ${v.length} знаков → нейтральная фраза`)
        n.inputs[k] = neutral
      } else if (keeps(n.class_type, k)) {
        report.untouched.push(where(nid, k))
      } else {
        if (v !== '') report.blanked.push(where(nid, k))
        n.inputs[k] = ''
      }
    }
    for (const k of ['seed', 'noise_seed']) if (typeof n.inputs[k] === 'number') n.inputs[k] = 42
  }
  return { graph: g, report }
}

/** Запрос, который безголовый ComfyUI-фронтенд не должен выполнять: он писал бы в настройки и userdata владельца. */
export function isSettingsWrite(method: string, url: string): boolean {
  if (!['POST', 'PUT', 'DELETE'].includes(method.toUpperCase())) return false
  let path: string
  try { path = new URL(url).pathname } catch { return false }
  return /^\/(api\/)?(settings|userdata)(\/|$)/.test(path)
}

// ───── описание пайплайна ─────

const MODEL_DIRS: Array<[string, string, string]> = [
  // класс, вход, папка в models/ (для списка `models`)
  ['UNETLoader', 'unet_name', 'diffusion_models'], ['CheckpointLoaderSimple', 'ckpt_name', 'checkpoints'],
  ['CLIPLoader', 'clip_name', 'text_encoders'], ['VAELoader', 'vae_name', 'vae'],
  ['UltralyticsDetectorProvider', 'model_name', 'ultralytics'], ['SAMLoader', 'model_name', 'sams'],
  ['UpscaleModelLoader', 'model_name', 'upscale_models'],
]

export const familyOf = (file: string): string | undefined => {
  const dir = file.includes('/') ? file.split('/')[0]! : ''
  const f = dir.toLowerCase().replace(/[^a-z0-9_-]/g, '-').slice(0, 40)
  return f || undefined
}

const near = (cur: number, list: number[]) => [...new Set([...list, cur])].sort((a, b) => a - b).map(String)

export interface BuildOptions {
  id: string
  title: string
  group?: { id: string; label?: string }
  variant?: string
  vramGb?: number
  estSeconds?: number
}

export interface BuildResult {
  pipeline: Pipeline
  notes: string[]
}

export function buildPipeline(g: Workflow, o: BuildOptions): BuildResult {
  const notes: string[] = []
  const ids = Object.keys(g).sort(byId)
  const titleOf = (id: string) => g[id]!._meta!.title!
  const params: PipelineParam[] = []
  const names = new Set<string>()
  const add = (p: PipelineParam) => {
    let name = p.name
    for (let i = 2; names.has(name); i++) name = `${p.name}_${i}`
    names.add(name)
    params.push({ ...p, name })
  }
  const lit = (id: string, input: string) => {
    const v = g[id]!.inputs[input]
    return v !== undefined && !isLink(v) && classify(g[id]!.class_type, input) ? v : undefined
  }
  /** Текст кодировщика: сам литерал, а если вход — связь, то литерал источника; иначе нейтральная фраза (не «12,0» от String(массив)). */
  const textOf = (encId: string, fallback: string): string => {
    let v: unknown = g[encId]!.inputs.text
    for (let hop = 0; isLink(v) && hop < 8; hop++) {
      const src = g[String(v[0])]
      v = src ? (src.inputs.value ?? src.inputs.text ?? src.inputs.string ?? src.inputs.string_a) : undefined
    }
    return typeof v === 'string' && v !== '' ? v : fallback
  }
  const out = ids.find((i) => OUTPUT_CLASSES.has(g[i]!.class_type))
  if (!out) throw new ImportError('В графе нет ноды сохранения.', 'NO_OUTPUT')

  const image = ids.find((i) => g[i]!.class_type === 'LoadImage')
  const video = ids.find((i) => g[i]!.class_type === 'VHS_LoadVideo' || g[i]!.class_type === 'LoadVideo')
  if (image) add({ name: 'image', type: 'image', label: 'Картинки', node: titleOf(image), input: 'image', required: true })
  if (video) add({ name: 'video', type: 'video', label: 'Видео', node: titleOf(video), input: 'video', required: true })

  const main = mainSampler(g)
  const encoders = (s: string | null, key: 'positive' | 'negative') => (s ? findEncoder(g, g[s]!.inputs[key]) : null)
  const pos = encoders(main, 'positive')
  const neg = encoders(main, 'negative')
  if (pos) add({ name: 'prompt', type: 'text', label: 'Что должно получиться', node: titleOf(pos), input: 'text', default: textOf(pos, NEUTRAL.positive), hint: 'По-английски, описанием результата, а не командой' })

  const models: string[] = []
  const folders: string[] = []
  for (const id of ids) {
    const n = g[id]!
    for (const [cls, input, dir] of MODEL_DIRS) {
      const v = n.class_type === cls ? n.inputs[input] : undefined
      if (typeof v !== 'string') continue
      const path = `${dir}/${v}`
      if (!models.includes(path)) models.push(path)
      const inf = classify(cls, input)
      if (inf?.kind) {
        const family = familyOf(v)
        const base = inf.kind === 'diffusion' ? 'model' : inf.kind
        add({
          name: base, type: 'model', kind: inf.kind, ...(family ? { family } : {}),
          label: inf.kind === 'diffusion' ? 'Модель' : inf.kind === 'text_encoder' ? 'Текстовый кодировщик' : 'VAE',
          node: titleOf(id), input, default: v, ...(inf.kind === 'diffusion' ? { compare: true } : {}),
        })
        if (inf.kind === 'diffusion' && family) folders.push(family)
      }
    }
  }
  const model = params.filter((p) => p.type === 'model' && p.kind === 'diffusion')
  if (neg) add({ name: 'negative', type: 'text', label: 'Чего не надо', node: titleOf(neg), input: 'text', default: textOf(neg, NEUTRAL.negative), hint: 'Работает только при CFG выше 1' })

  if (main) {
    const d = lit(main, 'denoise')
    if (typeof d === 'number') add({ name: 'denoise', type: 'select', label: 'Насколько менять', node: titleOf(main), input: 'denoise', default: String(d), options: near(d, [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 1]), compare: true })
    const st = lit(main, 'steps')
    if (typeof st === 'number') add({ name: 'steps', type: 'int', label: 'Шаги', node: titleOf(main), input: 'steps', default: st, min: 1, max: Math.max(50, st * 3) })
    const cfg = lit(main, 'cfg')
    if (typeof cfg === 'number') add({ name: 'cfg', type: 'select', label: 'CFG', node: titleOf(main), input: 'cfg', default: String(cfg), options: near(cfg, [1, 1.5, 2, 3, 4, 5, 7]) })
  }
  const size = ids.find((i) => g[i]!.class_type === 'ImageScaleToTotalPixels')
  const mp = size ? lit(size, 'megapixels') : undefined
  if (size && typeof mp === 'number') add({ name: 'megapixels', type: 'select', label: 'Размер работы', node: titleOf(size), input: 'megapixels', default: String(mp), options: near(mp, [1, 1.5, 2, 3]) })
  if (main) {
    const seedKey = 'seed' in g[main]!.inputs ? 'seed' : 'noise_seed' in g[main]!.inputs ? 'noise_seed' : undefined
    if (seedKey && typeof lit(main, seedKey) === 'number') add({ name: 'seed', type: 'seed', label: 'Сид', node: titleOf(main), input: seedKey, default: 42 })
  }
  // Лица: второй сэмплер-FaceDetailer, когда главный — KSampler, и drop_size у любого FaceDetailer.
  for (const f of ids.filter((i) => g[i]!.class_type === 'FaceDetailer')) {
    const own = f !== main
    const fp = encoders(f, 'positive')
    if (own && fp && fp !== pos) add({ name: 'face_prompt', type: 'text', label: 'Каким сделать лицо', node: titleOf(fp), input: 'text', default: textOf(fp, NEUTRAL.face), hint: 'Промпт только для перерисовки лиц, по-английски' })
    const fd = own ? lit(f, 'denoise') : undefined
    if (typeof fd === 'number') add({ name: 'face_denoise', type: 'select', label: 'Насколько менять лицо', node: titleOf(f), input: 'denoise', default: String(fd), options: near(fd, [0.2, 0.3, 0.35, 0.45, 0.55]), compare: true })
    const dropSize = g[f]!.inputs.drop_size
    if (typeof dropSize === 'number') add({ name: 'face_min', type: 'select', label: 'Лица меньше — не трогать', node: titleOf(f), input: 'drop_size', default: String(dropSize), options: near(dropSize, [32, 64, 128]), hint: 'В пикселях' })
  }

  const order = ['image', 'video', 'prompt', 'model', 'negative']
  const rank = (n: string) => (order.includes(n) ? order.indexOf(n) : order.length)
  params.sort((a, b) => rank(a.name) - rank(b.name))

  let lora: Pipeline['lora']
  const styleLora = ids.find((i) => LORA_CLASSES.has(g[i]!.class_type) && titleOf(i) === 'Style LoRA')
  if (styleLora) {
    if (folders[0]) lora = { family: folders[0], after: 'Style LoRA' }
    else notes.push('У файла модели нет папки, семейство LoRA неизвестно: блок lora не добавлен (допишите руками, если нужны свои LoRA).')
  }

  const kind = VIDEO_OUTPUTS.has(g[out]!.class_type) ? 'video' : 'image'
  const first = image ?? video
  const pipeline: Pipeline = {
    id: o.id,
    title: o.title,
    description: `Свой граф ComfyUI, импортирован кодом: ${Object.keys(g).length} нод, ${params.length} параметров. Подписи и пределы проверьте глазами.`,
    kind,
    ...(o.group ? { group: o.group } : {}),
    ...(o.variant ? { variant: o.variant } : {}),
    params,
    ...(first ? { each: { param: image ? 'image' : 'video', max: 200 } } : {}),
    ...(lora ? { lora } : {}),
    output: { node: titleOf(out), input: 'filename_prefix' },
    vramGb: o.vramGb ?? 12,
    estSeconds: o.estSeconds ?? 60,
    models,
  }
  if (!model.length) notes.push('Загрузчика диффузионной модели (UNETLoader) нет: параметр «Модель» не создан.')
  if (o.vramGb === undefined || o.estSeconds === undefined) notes.push('vramGb и estSeconds — заглушки (12 ГБ, 60 с): поправьте после пробного прогона.')
  return { pipeline, notes }
}
