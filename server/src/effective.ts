// Какие значения параметров получит один шаг. Чистая функция: тесты видят порядок слоёв, а не весь исполнитель.
import type { Pipeline } from '../../shared/types.ts'

export type Values = Record<string, string | number>

/** Значения набора по его id; неизвестный id — пусто (запрос с таким id отсеивается раньше, в quote.ts). */
function presetValues(p: Pipeline, id: unknown): Values {
  return p.presets?.find((x) => x.id === id)?.values ?? {}
}

/**
 * Итоговые значения шага, от слабых слоёв к сильным:
 *   по умолчанию ← params запроса ← набор из params.preset ← набор этого шага (vary по «preset») ← значения шага.
 * `stepValues` — то, что знает только шаг: файл, сид, вариант сравнения. Вариант `preset` сам раскрывается в набор.
 */
export function mergeValues(p: Pipeline, params: Values, stepValues: Values): Values {
  const out: Values = {}
  for (const spec of p.params) if (spec.default !== undefined) out[spec.name] = spec.default
  const { preset: chosen, ...plain } = params
  Object.assign(out, plain)
  Object.assign(out, presetValues(p, chosen))
  const { preset: stepPreset, ...rest } = stepValues
  Object.assign(out, presetValues(p, stepPreset))
  Object.assign(out, rest)
  return out
}
