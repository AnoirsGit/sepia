import type { NewRun, Pipeline, PipelineParam, SaveOptions, Upload } from '@contract'
import { countWord } from '@/shared/lib/format'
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
  /** «Куда сохранить»: пустая папка — корень, пустой шаблон — по умолчанию (в запрос не попадают). */
  save: { dir: string; pattern: string }
}

/** Параметр, который можно сравнивать между вариантами (в описании пайплайна помечен `compare`). */
export const compareParam = (p: Pipeline): PipelineParam | undefined => p.params.find((x) => x.compare && x.type === 'select')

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
  if (d.vary && cp && d.vary.values.length < 2) gaps.push(`${cp.label}: выбери хотя бы два`)
  return gaps
}

/**
 * Форма → запрос контракта. Параметр `each` уходит в `items` (по значению на шаг), остальное — в `params`.
 * Значение картинки — имя файла, под которым сервер его принял (`Upload.name`), а не имя у человека.
 */
export function buildRequest(p: Pipeline, d: Draft): NewRun {
  const params: Record<string, string | number> = {}
  let items: Array<string | number> | undefined
  for (const prm of p.params) {
    const isEach = p.each?.param === prm.name
    if (d.vary && d.vary.param === prm.name) continue // значение идёт в `vary`, а не в общие параметры
    if (prm.type === 'image' || prm.type === 'video') {
      const ups = d.uploads[prm.name] ?? []
      if (isEach) items = ups.map((u) => u.name)
      else if (ups[0]) params[prm.name] = ups[0].name
    } else if (prm.type === 'seed' && isEach) {
      const base = Number(d.values[prm.name] ?? prm.default ?? 0)
      const n = Math.max(1, Math.min(d.seedCount, p.each!.max))
      items = Array.from({ length: n }, (_, i) => base + i)
    } else if (!isEmpty(d.values[prm.name])) {
      params[prm.name] = d.values[prm.name]!
    }
  }
  return { pipelineId: p.id, params, ...(items ? { items } : {}), ...(d.vary ? { vary: { param: d.vary.param, values: d.vary.values } } : {}), ...saveOf(d) }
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

/** `save` в запрос — только если что-то вписано: пустое значит «как по умолчанию». */
function saveOf(d: Draft): { save?: SaveOptions } {
  const dir = d.save.dir.trim()
  const pattern = d.save.pattern.trim()
  if (!dir && !pattern) return {}
  return { save: { ...(dir ? { dir } : {}), ...(pattern ? { pattern } : {}) } }
}

const saveKey = (pipelineId: string) => `sepia.save.${pipelineId}`

/** Последние папка и шаблон этого пайплайна — из браузера (память может быть закрыта, тогда пусто). */
export function loadSave(pipelineId: string): Draft['save'] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(saveKey(pipelineId)) ?? 'null')
    if (v && typeof v === 'object') {
      const o = v as Record<string, unknown>
      return { dir: typeof o.dir === 'string' ? o.dir : '', pattern: typeof o.pattern === 'string' ? o.pattern : '' }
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
