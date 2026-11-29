// Оценка до запуска — вид нулевого шага: секунды берём из описания пайплайна (basis 'manifest').
import { createHash } from 'node:crypto'
import type { NewRun, Pipeline, Quote } from '../../shared/types.ts'

/** JSON с отсортированными ключами: одинаковые параметры дают одинаковую строку, а значит и хэш. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Список ошибок проверки параметров по описанию пайплайна; пусто — параметры годны. */
export function validateParams(p: Pipeline, req: NewRun): string[] {
  const errors: string[] = []
  const params = req.params ?? {}
  const items = req.items ?? []
  const known = new Set(p.params.map((x) => x.name))
  for (const key of Object.keys(params)) if (!known.has(key)) errors.push(`лишний параметр «${key}»`)

  for (const spec of p.params) {
    const isEach = p.each?.param === spec.name
    const value = params[spec.name]
    // Параметр `each` задаётся списком items, поэтому отдельного значения от него не требуем.
    if (value === undefined || value === '') {
      if (spec.required && !(isEach && items.length > 0)) errors.push(`нет обязательного параметра «${spec.name}» (${spec.label})`)
      continue
    }
    if (spec.type === 'int' || spec.type === 'seed') {
      if (typeof value !== 'number' || !Number.isInteger(value)) errors.push(`«${spec.name}» должно быть целым числом`)
      else {
        if (spec.min !== undefined && value < spec.min) errors.push(`«${spec.name}» меньше ${spec.min}`)
        if (spec.max !== undefined && value > spec.max) errors.push(`«${spec.name}» больше ${spec.max}`)
      }
    } else if (typeof value !== 'string') {
      errors.push(`«${spec.name}» должно быть строкой`)
    } else if (spec.type === 'select' && !spec.options?.includes(value)) {
      errors.push(`«${spec.name}»: значение «${value}» не из списка (${spec.options?.join(', ')})`)
    }
  }
  if (p.each && items.length > p.each.max) errors.push(`шагов ${items.length}, а в этом пайплайне не больше ${p.each.max}`)
  return errors
}

export function makeQuote(p: Pipeline, req: NewRun): Quote {
  const steps = req.items && req.items.length > 0 ? req.items.length : 1
  const seconds = p.estSeconds * steps
  const paramsHash = createHash('sha256')
    .update(canonical({ pipelineId: p.id, params: req.params ?? {}, items: req.items ?? [] }))
    .digest('hex')
  return { credits: seconds, seconds, steps, basis: 'manifest', samples: 0, paramsHash }
}
