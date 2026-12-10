// Шаг 13з: лестница повторов — что делать после сбоя каждого вида, и где остановиться.
//
// Шаг 6 развёл сбои по видам, но отвечал на все одинаково: шаг `failed`. Здесь ответ — по виду (урок 02, п. 8:
// повторяют то, что может пройти со второго раза, а ответ «нет» не повторяют). Нехватка памяти — повтор полегче,
// следующая ступень лестницы из pipeline.json. Ошибка исполнения — один повтор с теми же параметрами. Прерывание и
// сбой служебного вызова — повтор после паузы, экспонента с джиттером. Файл, граф, срок — никогда: упадёт так же.
// Исход неизвестен — решает человек (правило 2).
//
// Повтор — не новый шаг: тот же ключ, та же строка, следующая отправка (`submissions + 1` → новый prompt_id, шаг 2).
// Где шаг стоит на лестнице, лежит не в памяти, а в журнале: событие `step.retrying` пишется вместе со списанием
// упавшей попытки одной транзакцией под арендой (`retryStep`). Воркер умер — следующий читает события (`triesOf`) и
// продолжает с той же ступени, с тем же счётом попыток (шаг 3).
import type pg from 'pg'
import type { Failure, LadderRung, Pipeline } from '../../shared/types.ts'
import type { Values } from './effective.ts'

/** Что делать после сбоя. */
export type RetryHow =
  | 'ladder' // повтор полегче: следующая ступень лестницы
  | 'once' // один повтор с теми же параметрами
  | 'backoff' // повтор с теми же параметрами после паузы, пауза растёт
  | 'never' // повтор не поможет: тот же вход, тот же граф, тот же срок
  | 'human' // исход неизвестен: повтор может дать дубль, решает человек

export interface RetryRule {
  how: RetryHow
  /**
   * Задача у ComfyUI уже кончилась — ошибкой или прерыванием, это видно в её истории. Следующая попытка — новая
   * отправка, сверять нечего. Без `fresh` задача могла досчитаться (сбоил служебный вызов): сначала сверка.
   */
  fresh?: boolean
}

/**
 * Ответ на каждый вид сбоя. `Record<Failure, …>`: новый вид в FAILURES без строки здесь не соберётся — решать, повторять
 * ли его, придётся сразу, а не «по умолчанию».
 */
export const RETRY: Record<Failure, RetryRule> = {
  input_too_large: { how: 'never' }, // тот же файл больше того же предела загрузки
  input_changed: { how: 'never' }, // файл пропал или стал другим: повтор взял бы не то, что ставил человек
  graph_rejected: { how: 'never' }, // нет ноды, модели, вход не того вида — тот же граф не примут и во второй раз
  out_of_memory: { how: 'ladder', fresh: true }, // те же параметры упадут так же; полегче — может пройти
  execution_error: { how: 'once', fresh: true }, // бывает случайным (драйвер, гонка в ноде), но второй раз подряд — уже не случай
  interrupted: { how: 'backoff', fresh: true }, // прервал кто-то другой: дать ему карту и вернуться
  deadline: { how: 'never' }, // считалась намного дольше оценки: повтор сжёг бы ещё столько же
  no_result: { how: 'never' }, // «готово» без файла — граф сохраняет не туда; повтор сохранит туда же
  provider_error: { how: 'backoff', fresh: false }, // служебный вызов ответил не так: связь моргнула, задача могла досчитаться
  outcome_unknown: { how: 'human' }, // правило 2: вслепую не повторяем
  internal: { how: 'never' }, // наша ошибка: повтор её не починит, её надо прочитать
}

/** Где шаг на лестнице. Считается из событий `step.retrying` этого шага. */
export interface Tries {
  n: number // номер текущей попытки: 1 + сколько повторов записано
  rung: number // ступень лестницы; 0 — параметры запроса
  values: Values // значения ступени поверх значений шага; на нулевой — пусто
  once: number // сколько было повторов «с теми же» (после ошибки исполнения)
  waits: number // сколько было повторов с паузой — показатель экспоненты
  base: number // `submissions` к началу этой попытки: от неё считается потолок «задача пропадала» (шаг 2)
}

export const FIRST_TRY: Tries = { n: 1, rung: 0, values: {}, once: 0, waits: 0, base: 0 }

/** Запись об упавшей попытке — тело события `step.retrying`. */
export interface RetryRecord {
  try: number // какая попытка упала
  failure: Failure
  error: string
  gpuSeconds: number // сколько карта отработала на эту попытку (списано)
  how: Exclude<RetryHow, 'never' | 'human'>
  rung: number // ступень следующей попытки
  values: Values // её значения
  delayMs: number // пауза перед следующей попыткой
  submissions: number // сколько раз шаг уходил в ComfyUI к этому моменту
}

/** Состояние попыток шага из журнала: события читаются по порядку, последнее задаёт ступень. */
export async function triesOf(pool: pg.Pool, runId: string, seq: number): Promise<Tries> {
  const { rows } = await pool.query<{ payload: RetryRecord }>(
    `SELECT payload FROM events WHERE run_id = $1 AND type = 'step.retrying' AND (payload->>'seq')::int = $2 ORDER BY id`, [runId, seq])
  return rows.reduce<Tries>((t, { payload: r }) => ({
    n: t.n + 1,
    rung: r.rung,
    values: r.values ?? {},
    once: t.once + (r.how === 'once' ? 1 : 0),
    waits: t.waits + (r.how === 'backoff' ? 1 : 0),
    base: r.submissions,
  }), FIRST_TRY)
}

/**
 * Пауза «полный джиттер» (урок 02, п. 8, формула AWS): случайно от нуля до min(потолок, база · 2^n). Растёт вдвое —
 * чтобы не долбить того, кто сбоит; случайная — чтобы повторы разных шагов не пришли разом; потолок — чтобы десятая
 * пауза не стала семнадцатиминутной.
 */
export function backoffMs(n: number, baseMs: number, capMs: number, rand: () => number = Math.random): number {
  return Math.round(rand() * Math.min(capMs, baseMs * 2 ** n))
}

/** «-25%», «+50%»: относительное значение ступени. */
export const RELATIVE = /^([+-]\d{1,3})%$/

/**
 * Значения одной ступени при текущих значениях шага `at`. Относительное — от значения на прошлой ступени, до чётного
 * (размеры кадра у видеомоделей чётные) и в пределах `min`–`max` параметра: ниже допустимого лестница не опустит.
 */
export function rungValues(p: Pipeline, rung: LadderRung, at: Values): Values {
  const out: Values = {}
  for (const [name, v] of Object.entries(rung)) {
    const m = typeof v === 'string' ? RELATIVE.exec(v) : null
    if (!m) { out[name] = v; continue }
    const spec = p.params.find((x) => x.name === name)
    let x = 2 * Math.round((Number(at[name] ?? spec?.default) * (1 + Number(m[1]) / 100)) / 2)
    if (spec?.min !== undefined) x = Math.max(spec.min, x)
    if (spec?.max !== undefined) x = Math.min(spec.max, x)
    out[name] = x
  }
  return out
}

export type Decision =
  | { retry: true; how: RetryRecord['how']; rung: number; values: Values; delayMs: number; fresh: boolean }
  | { retry: false; why: string | null } // why — почему повтора не будет, хотя вид его допускает (потолок); null — вид не повторяют

/**
 * Решение после упавшей попытки. Чистая функция: вид сбоя, где шаг на лестнице, потолок попыток и текущие значения шага
 * (`effective`, уже с прошлыми ступенями) → повторять ли, с чем и через сколько. Потолок секунд карты здесь не виден —
 * его держит база при записи повтора (`retryStep`), там же, где бронь шага 5.
 */
export function decide(p: Pipeline, failure: Failure, t: Tries, c: { maxTries: number; baseMs: number; capMs: number }, effective: Values, rand: () => number = Math.random): Decision {
  const rule = RETRY[failure]
  if (rule.how === 'never' || rule.how === 'human') return { retry: false, why: null }
  if (t.n >= c.maxTries) return { retry: false, why: `попыток ${t.n} из ${c.maxTries}` }
  const fresh = rule.fresh === true
  if (rule.how === 'once') {
    return t.once > 0 ? { retry: false, why: 'повтор с теми же параметрами уже был' } : { retry: true, how: 'once', rung: t.rung, values: t.values, delayMs: 0, fresh }
  }
  if (rule.how === 'backoff') return { retry: true, how: 'backoff', rung: t.rung, values: t.values, delayMs: backoffMs(t.waits, c.baseMs, c.capMs, rand), fresh }
  const ladder = p.ladder ?? []
  if (!ladder.length) return { retry: false, why: 'лестницы у пайплайна нет — полегче повторять нечем' }
  let values = t.values
  for (let r = t.rung; r < ladder.length; r++) {
    const at = { ...effective, ...values }
    const next = { ...values, ...rungValues(p, ladder[r]!, at) }
    // Ступень, которая ничего не меняет (человек уже поставил легче), попытки не стоит: сразу следующая.
    if (Object.entries(next).some(([k, v]) => at[k] !== v)) return { retry: true, how: 'ladder', rung: r + 1, values: next, delayMs: 0, fresh }
    values = next
  }
  return { retry: false, why: `лестница кончилась: ступеней ${ladder.length}` }
}
