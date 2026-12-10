// Оценка «сколько секунд карты» и отпечаток запуска (шаг 5; урок agent-execution/05, пункты 4–5).
//
// Оценка — по своей истории: сколько секунд карта тратила на мегапиксель у этого пайплайна с этой моделью.
// Истории мало — берётся число из описания пайплайна (`estSeconds`). Шаг 13ж: у пайплайна с `units` (картинка → видео)
// «размер шага» — не мегапиксели входного файла, а произведение параметров: мегапиксели кадра × секунды ролика.
// Отпечаток — то, на что человек говорит «да»: пайплайн, его граф, параметры и файлы. Поменялось хоть что-то — отпечаток другой, прежнее согласие не подходит.
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import type { Config } from './config.ts'
import { isFsItem, openFsInput, type FsMeta } from './fsitems.ts'
import { readablePath } from './guard.ts'
import { imageSize } from './imagesize.ts'
import type { LoadedPipeline, Workflow } from './pipelines.ts'
import { probeVideo } from './probe.ts'
import { canonical, makeQuote, type Price } from './quote.ts'
import { graphValue, mergeValues } from './effective.ts'
import { itemOf, stepCount, type RunInput } from './runs.ts'
import type { NewRun, Pipeline, Quote } from '../../shared/types.ts'

const HISTORY = 30 // сколько последних шагов смотрим
const MIN_SAMPLES = 3 // меньше — истории не верим, берём число из описания пайплайна
const HEAD_BYTES = 256 * 1024 // размер картинки читается из заголовка файла, целиком файл не нужен

/** Отпечаток графа: поменяли ноду или связь — отпечаток другой. */
export const graphHash = (wf: Workflow): string => createHash('sha256').update(canonical(wf)).digest('hex')

/** Запрос, из которого получился этот прогон, — чтобы отпечаток прогона совпадал с отпечатком из `/quote`. */
function requestOf(input: RunInput): NewRun {
  return {
    pipelineId: input.pipeline, params: input.params, items: input.items,
    ...(input.vary ? { vary: input.vary } : {}), ...(input.save ? { save: input.save } : {}),
    ...(input.loras?.length ? { loras: input.loras } : {}), ...(input.nodes && Object.keys(input.nodes).length ? { nodes: input.nodes } : {}),
  }
}

/** Отпечаток прогона, как он запустился бы сейчас: параметры и файлы — из прогона, граф — из каталога этого процесса. */
export function runHash(lp: LoadedPipeline, input: RunInput): string {
  return makeQuote(lp.pipeline, requestOf(input), input.fsMeta, graphHash(lp.workflow)).paramsHash
}

/** Мегапиксели входа: у картинки ширина × высота, у видео — ещё × секунды. null — размер не узнать. */
async function unitsOfFile(real: string, kind: 'image' | 'video'): Promise<number | null> {
  try {
    if (kind === 'video') {
      const v = await probeVideo(real)
      return v.width && v.height && v.seconds ? (v.width * v.height * v.seconds) / 1e6 : null
    }
    const f = await open(real, 'r')
    try {
      const buf = Buffer.alloc(HEAD_BYTES)
      const { bytesRead } = await f.read(buf, 0, HEAD_BYTES, 0)
      const s = imageSize(buf.subarray(0, bytesRead))
      return s ? (s.width * s.height) / 1e6 : null
    } finally {
      await f.close()
    }
  } catch {
    return null
  }
}

/**
 * Размер шага из параметров (шаг 13ж): произведение значений `units` в графе — у «картинка → видео» мегапиксели кадра
 * × секунды. Значения сводятся так же, как для графа шага (`mergeValues`, `graphValue`): что считает карта, то и мерим.
 * null — у пайплайна нет `units` или значение не число.
 */
export function unitsOfParams(p: Pipeline, values: Record<string, string | number>): number | null {
  if (!p.units?.length) return null
  let units = 1
  for (const name of p.units) {
    const spec = p.params.find((x) => x.name === name)
    const v = spec && values[name] !== undefined ? Number(graphValue(spec, values[name]!)) : NaN
    if (!Number.isFinite(v) || v <= 0) return null
    units *= v
  }
  return units
}

/** Что известно о шаге до запуска: размер входа и ключ истории (модель). */
export interface StepShape { units: number | null; key: string }

/** Размер входа и ключ истории для каждого шага прогона. Файл не открылся — `units: null`, оценка возьмётся из описания. */
export async function shapeSteps(config: Config, lp: LoadedPipeline, input: RunInput): Promise<StepShape[]> {
  const p = lp.pipeline
  const each = p.each ? p.params.find((x) => x.name === p.each!.param) : undefined
  const fileKind = each?.type === 'image' || each?.type === 'video' ? each.type : null
  const sizes = new Map<string, number | null>() // один файл — один раз, сколько бы вариантов у него ни было
  const out: StepShape[] = []
  for (let seq = 1; seq <= stepCount(input); seq++) {
    const { item, variant } = itemOf(input, seq)
    // Модель сильно меняет скорость (быстрый ESRGAN и тяжёлый x4 отличаются в десятки раз) — история считается по каждой отдельно.
    const model = input.vary?.param === 'model' && variant !== null ? variant : input.params.model
    let units: number | null = null
    if (p.units?.length) {
      // Работа задаётся параметрами, а не входом: вариант сравнения и сид шага — как в графе шага (execute.ts, doStep).
      const step: Record<string, string | number> = {}
      if (input.vary && variant !== null) step[input.vary.param] = variant
      if (p.each && typeof item === 'number') step[p.each.param] = item
      units = unitsOfParams(p, mergeValues(p, input.params, step))
    } else if (fileKind && typeof item === 'string') {
      if (!sizes.has(item)) {
        let real: string | null = null
        try {
          real = isFsItem(item) ? (await openFsInput(config.roots, item, input.fsMeta?.[item])).real : await readablePath(join(config.dataDir, 'uploads'), item)
        } catch { /* файла нет или он изменился: шаг скажет об этом сам, оценке хватит числа из описания */ }
        sizes.set(item, real ? await unitsOfFile(real, fileKind) : null)
      }
      units = sizes.get(item) ?? null
    }
    out.push({ units, key: model === undefined ? '' : String(model) })
  }
  return out
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export interface Estimate { perStep: number[]; basis: Quote['basis']; samples: number }

/**
 * Оценка каждого шага в секундах карты. По истории: медиана «секунд на мегапиксель» последних шагов этого пайплайна
 * с той же моделью, умноженная на мегапиксели входа. Медиана, а не среднее: первый шаг после холодного старта грузит
 * модель и считается в разы дольше — среднее он бы утащил. Нет размера или истории — `estSeconds` из описания.
 */
export async function estimateSteps(pool: pg.Pool | null, lp: LoadedPipeline, shapes: StepShape[]): Promise<Estimate> {
  // Число из описания — оценка шага при значениях по умолчанию. У пайплайна с `units` (шаг 13ж) оно растёт в той же
  // пропорции, что размер шага: 720p × 5 с — в ~4 раза больше работы, чем 512p × 3 с, и оценка не может быть одной.
  const base = unitsOfParams(lp.pipeline, mergeValues(lp.pipeline, {}, {}))
  const manifestOf = (s: StepShape) => (base && s.units !== null ? Math.max(1, Math.ceil(lp.pipeline.estSeconds * s.units / base)) : lp.pipeline.estSeconds)
  const rates = new Map<string, { perUnit: number | null; perStep: number | null; n: number }>()
  if (pool) {
    for (const key of new Set(shapes.map((s) => s.key))) {
      const { rows } = await pool.query<{ gpu: number; units: number | null }>(
        `SELECT (s.result->>'gpuSeconds')::float8 AS gpu, (s.result->'est'->>'units')::float8 AS units
         FROM steps s JOIN runs r ON r.id = s.run_id
         WHERE r.input->>'pipeline' = $1 AND s.seq > 0 AND s.status = 'succeeded'
           AND s.result->'est'->>'key' = $2 AND (s.result->>'gpuSeconds')::float8 > 0
         ORDER BY s.updated_at DESC LIMIT ${HISTORY}`, [lp.pipeline.id, key])
      const withUnits = rows.filter((x) => x.units !== null && x.units > 0)
      rates.set(key, {
        perUnit: withUnits.length >= MIN_SAMPLES ? median(withUnits.map((x) => x.gpu / x.units!)) : null,
        perStep: rows.length >= MIN_SAMPLES ? median(rows.map((x) => x.gpu)) : null,
        n: rows.length,
      })
    }
  }
  let fromHistory = 0
  const perStep = shapes.map((s) => {
    const r = rates.get(s.key)
    const secs = r && s.units !== null && r.perUnit !== null ? r.perUnit * s.units : r && s.units === null && r.perStep !== null ? r.perStep : null
    if (secs === null) return manifestOf(s)
    fromHistory++
    return Math.max(1, Math.ceil(secs))
  })
  const all = fromHistory === shapes.length && shapes.length > 0
  return { perStep, basis: all ? 'history' : 'manifest', samples: all ? [...rates.values()].reduce((a, r) => a + r.n, 0) : 0 }
}

/** Оценка до запуска: секунды карты по шагам и отпечаток того, что будет запущено. */
export async function quoteRun(pool: pg.Pool | null, config: Config, lp: LoadedPipeline, req: NewRun, fsMeta?: FsMeta): Promise<Price & { perStep: number[] }> {
  const base = makeQuote(lp.pipeline, req, fsMeta, graphHash(lp.workflow))
  const input: RunInput = { pipeline: lp.pipeline.id, params: req.params ?? {}, items: req.items ?? [], vary: req.vary ?? null, save: req.save ?? null, ...(fsMeta && Object.keys(fsMeta).length ? { fsMeta } : {}) }
  const est = await estimateSteps(pool, lp, await shapeSteps(config, lp, input))
  const seconds = est.perStep.reduce((a, b) => a + b, 0)
  return { ...base, credits: seconds, seconds, basis: est.basis, samples: est.samples, perStep: est.perStep }
}
