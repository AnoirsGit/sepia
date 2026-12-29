import type { NodeEdits, LoraUse, NewRun, Pipeline, PipelineParam, Quote, SaveOptions, Upload } from '@contract'
import { countWord, formatDuration } from '@/shared/lib/format'
import { eachWord, varyWord } from '@/shared/lib/units'

export type Values = Record<string, string | number>
export type Uploads = Record<string, Upload[]>

export interface Draft {
  values: Values
  uploads: Uploads
  /** Сколько вариантов сида, если пайплайн делится на шаги по сиду. */
  seedCount: number
  /** «Сравнить варианты»: параметр с `compare` и выбранные для сравнения значения; null — обычный прогон. */
  vary: { param: string; values: string[] } | null
  /** Выбранный стиль (пресет пайплайна) или null — «свой»: поля заполнены руками. */
  preset: string | null
  /** Свои LoRA по порядку (для пайплайнов с `lora`); в запрос идут, если не пусто. */
  loras: LoraUse[]
  /** Правки литералов графа («Все ноды графа»): номер ноды → вход → значение; в запрос идут, если не пусто. */
  nodes: NodeEdits
  /** «Куда сохранить»: пустая папка — корень, пустой шаблон — по умолчанию (в запрос не попадают). */
  save: SaveDraft
}

/** Поля «Куда сохранить» в форме. `root` пусто — корень `outputs`; `onTaken` пусто — «добавить -2». */
export interface SaveDraft {
  dir: string
  pattern: string
  root?: string
  onTaken?: 'suffix' | 'skip'
}

/** Параметр, который можно сравнивать между вариантами (в описании пайплайна помечен `compare`). */
export const compareParam = (p: Pipeline): PipelineParam | undefined => p.params.find((x) => x.compare && (x.type === 'select' || x.type === 'model'))

export function defaultValues(p: Pipeline): Values {
  const v: Values = {}
  for (const prm of p.params) if (prm.default !== undefined) v[prm.name] = prm.default
  return v
}

export const randomSeed = () => Math.floor(Math.random() * 2_000_000_000)

const isEmpty = (v: unknown) => v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))

/** Чего не хватает до запуска — подписями полей, для сообщения человеку. */
export function missingFields(p: Pipeline, d: Draft): string[] {
  const gaps = p.params
    .filter((prm) => prm.required)
    .filter((prm) => (prm.type === 'image' || prm.type === 'video' ? !(d.uploads[prm.name]?.length) : isEmpty(d.values[prm.name])))
    .map((prm) => prm.label)
  // Сравнивать одно значение с самим собой незачем: нужно хотя бы два.
  const cp = compareParam(p)
  if (d.vary && d.vary.values.length < 2) gaps.push(`${d.vary.param === 'preset' ? 'Стиль' : (cp?.label ?? 'Вариант')}: выбери хотя бы два`)
  return gaps
}

/**
 * Форма → запрос контракта. Параметр `each` уходит в `items` (по значению на шаг), остальное — в `params`.
 * Значение картинки — имя файла, под которым сервер его принял (`Upload.name`), а не имя у человека.
 */
export function buildRequest(p: Pipeline, d: Draft): NewRun {
  const params: Record<string, string | number> = {}
  // Значения набора на сервере перекрывают `params` (docs/contract.md, «Пресеты»), поэтому поля, которые задаёт
  // стиль, в params не кладём: иначе в запросе лежало бы то, что всё равно будет проигнорировано.
  const owned = new Set(presetKeys(p, d))
  if (d.preset && d.vary?.param !== 'preset') params.preset = d.preset
  let items: Array<string | number> | undefined
  for (const prm of p.params) {
    const isEach = p.each?.param === prm.name
    if (d.vary && d.vary.param === prm.name) continue // значение идёт в `vary`, а не в общие параметры
    if (owned.has(prm.name)) continue // это поле задаёт стиль
    if (prm.type === 'image' || prm.type === 'video') {
      const ups = d.uploads[prm.name] ?? []
      if (isEach) items = ups.map((u) => u.name)
      else if (ups[0]) params[prm.name] = ups[0].name
    } else if (prm.type === 'seed' && isEach) {
      const base = Number(d.values[prm.name] ?? prm.default ?? 0)
      const n = Math.max(1, Math.min(d.seedCount, p.each!.max))
      items = Array.from({ length: n }, (_, i) => base + i)
    } else if (prm.type === 'text' && isEach) {
      items = String(d.values[prm.name] ?? '').split('\n').map((x) => x.trim()).filter(Boolean) // шаг 9б: строка — шаг
    } else if (!isEmpty(d.values[prm.name])) {
      params[prm.name] = d.values[prm.name]!
    }
  }
  return { pipelineId: p.id, params, ...(items ? { items } : {}), ...(d.vary ? { vary: { param: d.vary.param, values: d.vary.values } } : {}), ...saveOf(d), ...(p.lora && d.loras.length ? { loras: d.loras } : {}), ...(Object.keys(d.nodes).length ? { nodes: d.nodes } : {}) }
}

export function clampInt(prm: PipelineParam, raw: number): number {
  let n = Math.round(raw)
  if (Number.isNaN(n)) n = Number(prm.default ?? prm.min ?? 0)
  if (prm.min !== undefined) n = Math.max(prm.min, n)
  if (prm.max !== undefined) n = Math.min(prm.max, n)
  return n
}

/** «5 файлов × 4 модели = 20 шагов» при сравнении, иначе «20 шагов». Число шагов берём у сервера (оценка), слова — отсюда. */
export function stepsFormula(p: Pipeline, req: NewRun, steps: number): string {
  const stepsWord = countWord(steps, 'шаг', 'шага', 'шагов')
  if (!req.vary) return stepsWord
  const eachParam = p.each ? p.params.find((x) => x.name === p.each!.param) : undefined
  const files = req.items?.length ?? 1
  return `${eachParam ? eachWord(eachParam.type, files) : `${files}`} × ${varyWord(req.vary.param, req.vary.values.length)} = ${stepsWord}`
}

/** Цена словами. Карта не нужна (шаг 10) — платить нечем, и человеку важно другое: сколько ждать. */
export const costText = (q: Pick<Quote, 'seconds' | 'wallSeconds'>): string =>
  q.seconds === 0 && q.wallSeconds > 0 ? `без видеокарты, ~${formatDuration(q.wallSeconds)} на часах` : `~${formatDuration(q.seconds)} карты`

/** `save` в запрос — только если что-то вписано: пустое значит «как по умолчанию». */
function saveOf(d: Draft): { save?: SaveOptions } {
  const save = saveToRequest(d.save)
  return save ? { save } : {}
}

/** Форма → `save` запроса: стандартное (корень outputs, «добавить -2») в запрос не идёт. null — ничего вписано не было. */
export function saveToRequest(s: SaveDraft): SaveOptions | null {
  const dir = s.dir.trim()
  const pattern = s.pattern.trim()
  const root = s.root && s.root !== 'outputs' ? s.root : ''
  const skip = s.onTaken === 'skip'
  if (!dir && !pattern && !root && !skip) return null
  return { ...(root ? { root } : {}), ...(dir ? { dir } : {}), ...(pattern ? { pattern } : {}), ...(skip ? { onTaken: 'skip' as const } : {}) }
}

const saveKey = (pipelineId: string) => `sepia.save.${pipelineId}`

/** Последние папка и шаблон этого пайплайна — из браузера (память может быть закрыта, тогда пусто). */
export function loadSave(pipelineId: string): Draft['save'] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(saveKey(pipelineId)) ?? 'null')
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return {
        dir: typeof o.dir === 'string' ? o.dir : '', pattern: typeof o.pattern === 'string' ? o.pattern : '',
        ...(typeof o.root === 'string' && o.root ? { root: o.root } : {}), ...(o.onTaken === 'skip' ? { onTaken: 'skip' as const } : {}),
      }
    }
  } catch { /* нет или битое — как в первый раз */ }
  return { dir: '', pattern: '' }
}
export function rememberSave(pipelineId: string, save: Draft['save']): void {
  try { localStorage.setItem(saveKey(pipelineId), JSON.stringify(save)) } catch { /* ничего: просто не запомнится */ }
}

/**
 * Какому полю принадлежит ошибка: подделка начинает сообщение с «Папка:» или «Шаблон:»,
 * настоящий сервер — с имени поля запроса, `save.dir:` или `save.pattern:`.
 */
export function saveErrorField(message: string): 'dir' | 'pattern' | null {
  if (message.startsWith('Папка') || message.startsWith('save.dir')) return 'dir'
  if (message.startsWith('Шаблон') || message.startsWith('save.pattern')) return 'pattern'
  return null
}

/** Текст ошибки для человека: без служебного имени поля в начале. */
export function saveErrorText(message: string): string {
  return message.replace(/^save\.(dir|pattern):\s*/, '')
}

// ── Стили (пресеты) ─────────────────────────────────────────────────────────────────────────────

/**
 * Какие поля сейчас задаёт стиль: у выбранного набора — его ключи, при сравнении стилей — ключи всех наборов.
 * Именно их форма помечает «из стиля».
 */
export function presetKeys(p: Pipeline, d: Pick<Draft, 'preset' | 'vary'>): string[] {
  const presets = p.presets ?? []
  if (d.vary?.param === 'preset') return [...new Set(presets.flatMap((x) => Object.keys(x.values)))]
  const one = presets.find((x) => x.id === d.preset)
  return one ? Object.keys(one.values) : []
}

/** Выбрать стиль: его значения ложатся в поля (их можно править). `null` — «свой»: поля остаются как есть. */
export function selectPreset(p: Pipeline, d: Draft, id: string | null): Draft {
  const one = id ? p.presets?.find((x) => x.id === id) : undefined
  return { ...d, preset: one ? one.id : null, vary: d.vary?.param === 'preset' ? null : d.vary, values: one ? { ...d.values, ...one.values } : d.values }
}

/**
 * Правка поля. Честное и простое поведение: правишь поле, которое задаёт стиль, — стиль «снимается» (preset → null),
 * а значения остаются в полях и уходят в запрос как обычные параметры. Иначе сервер перекрыл бы правку набором,
 * а человек думал бы, что она сработала.
 */
export function editValue(p: Pipeline, d: Draft, name: string, v: string | number): Draft {
  const owned = presetKeys(p, d).includes(name) && d.vary?.param !== 'preset'
  return { ...d, values: { ...d.values, [name]: v }, preset: owned ? null : d.preset }
}

/** Сравнение стилей: все выбранные стили, по шагу на каждый. Вместо одного выбранного набора. */
export function setPresetVary(d: Draft, ids: string[] | null): Draft {
  return { ...d, preset: null, vary: ids ? { param: 'preset', values: ids } : d.vary?.param === 'preset' ? null : d.vary }
}

/** Подпись стиля по id: в сравнении и в листе показываем её, а не ключ. */
export const presetLabel = (p: Pipeline | undefined, id: string | number | null): string | null =>
  p?.presets?.find((x) => x.id === String(id))?.label ?? null
