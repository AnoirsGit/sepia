import type { NewRun, Pipeline, PipelineParam, Upload } from '@contract'

export type Values = Record<string, string | number>
export type Uploads = Record<string, Upload[]>

export interface Draft {
  values: Values
  uploads: Uploads
  /** Сколько вариантов сида, если пайплайн делится на шаги по сиду. */
  seedCount: number
}

export function defaultValues(p: Pipeline): Values {
  const v: Values = {}
  for (const prm of p.params) if (prm.default !== undefined) v[prm.name] = prm.default
  return v
}

export const randomSeed = () => Math.floor(Math.random() * 2_000_000_000)

const isEmpty = (v: unknown) => v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))

/** Чего не хватает до запуска — подписями полей, для сообщения человеку. */
export function missingFields(p: Pipeline, d: Draft): string[] {
  return p.params
    .filter((prm) => prm.required)
    .filter((prm) => (prm.type === 'image' ? !(d.uploads[prm.name]?.length) : isEmpty(d.values[prm.name])))
    .map((prm) => prm.label)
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
    if (prm.type === 'image') {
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
  return { pipelineId: p.id, params, ...(items ? { items } : {}) }
}

export function clampInt(prm: PipelineParam, raw: number): number {
  let n = Math.round(raw)
  if (Number.isNaN(n)) n = Number(prm.default ?? prm.min ?? 0)
  if (prm.min !== undefined) n = Math.max(prm.min, n)
  if (prm.max !== undefined) n = Math.min(prm.max, n)
  return n
}
