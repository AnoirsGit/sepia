import type { NewRun, Pipeline, PipelineParam, Upload } from '@contract'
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
  return { pipelineId: p.id, params, ...(items ? { items } : {}), ...(d.vary ? { vary: { param: d.vary.param, values: d.vary.values } } : {}) }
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
