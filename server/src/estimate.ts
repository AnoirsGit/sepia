// Оценка «сколько секунд карты» и отпечаток запуска (шаг 5; урок agent-execution/05, пункты 4–5).
//
// Оценка — по своей истории: сколько секунд карта тратила на мегапиксель у этого пайплайна с этой моделью
// (у строк текста, шаг 9г, — на знак). Истории мало — берётся число из описания пайплайна (`estSeconds`, у строк —
// `estPerChar` × знаки). Отпечаток — то, на что человек говорит «да»:
// пайплайн, его граф, параметры и файлы. Поменялось хоть что-то — отпечаток другой, прежнее согласие не подходит.
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import type { Config } from './config.ts'
import { isFsItem, openFsInput, type FsMeta } from './fsitems.ts'
import { readablePath } from './guard.ts'
import { imageSize } from './imagesize.ts'
import { eachIsText, type LoadedPipeline, type Workflow } from './pipelines.ts'
import { probeVideo } from './probe.ts'
import { canonical, makeQuote, type Price } from './quote.ts'
import { itemOf, stepCount, type RunInput } from './runs.ts'
import { needsCard } from '../../shared/tasks.ts'
import type { NewRun, Quote } from '../../shared/types.ts'

const HISTORY = 30 // сколько последних шагов смотрим
const MIN_SAMPLES = 3 // меньше — истории не верим, берём число из описания пайплайна
const HEAD_BYTES = 256 * 1024 // размер картинки читается из заголовка файла, целиком файл не нужен

/** Отпечаток графа: поменяли ноду или связь — отпечаток другой. */
export const graphHash = (wf: Workflow): string => createHash('sha256').update(canonical(wf)).digest('hex')

/**
 * Отпечаток того, что запустится: граф ComfyUI или, у пайплайна-команды (шаг 9а), программа с её argv. Поменяли
 * программу или аргумент — согласие на прежнюю не подходит, как и с изменённым графом.
 */
export const runnableHash = (lp: LoadedPipeline): string => lp.command ? createHash('sha256').update(canonical({ command: lp.command })).digest('hex') : lp.pipeline.runner ? createHash('sha256').update(canonical({ runner: lp.pipeline.runner })).digest('hex') : graphHash(lp.workflow)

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
  return makeQuote(lp.pipeline, requestOf(input), input.fsMeta, runnableHash(lp)).paramsHash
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

/** Что известно о шаге до запуска: размер входа (мегапиксели, у строки — знаки) и ключ истории (модель). */
export interface StepShape { units: number | null; key: string }

/** Знаки строки — кодовые точки, как у предела длины строки (шаг 9б): эмодзи — один знак. */
const charsOf = (line: string): number => [...line].length

/** Размер входа и ключ истории для каждого шага прогона. Файл не открылся — `units: null`, оценка возьмётся из описания. */
export async function shapeSteps(config: Config, lp: LoadedPipeline, input: RunInput): Promise<StepShape[]> {
  const p = lp.pipeline
  const each = p.each ? p.params.find((x) => x.name === p.each!.param) : undefined
  const fileKind = each?.type === 'image' || each?.type === 'video' ? each.type : null
  const lines = eachIsText(p) // шаг 9г: размер строки — её знаки, файла за ней нет
  const sizes = new Map<string, number | null>() // один файл — один раз, сколько бы вариантов у него ни было
  const out: StepShape[] = []
  for (let seq = 1; seq <= stepCount(input); seq++) {
    const { item, variant } = itemOf(input, seq)
    // Модель сильно меняет скорость (быстрый ESRGAN и тяжёлый x4 отличаются в десятки раз) — история считается по каждой отдельно.
    const model = input.vary?.param === 'model' && variant !== null ? variant : input.params.model
    let units: number | null = null
    if (lines && typeof item === 'string') units = charsOf(item)
    else if (fileKind && typeof item === 'string') {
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

/**
 * Секунды вверх до целых, не меньше одной. Допуск 1e-9 — от двоичных дробей: 0,1 × 30 в JavaScript — 3,0000000000000004,
 * и без допуска 30 знаков по 0,1 с стоили бы 4 секунды, а не 3.
 */
const ceilSeconds = (x: number): number => Math.max(1, Math.ceil(x - 1e-9))

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}

export interface Estimate { perStep: number[]; basis: Quote['basis']; samples: number }

/**
 * Оценка каждого шага в секундах карты. По истории: медиана «секунд на мегапиксель» (у строк — «секунд на знак»)
 * последних шагов этого пайплайна с той же моделью, умноженная на размер входа. Медиана, а не среднее: первый шаг после
 * холодного старта грузит модель и считается в разы дольше — среднее он бы утащил. Истории нет — число из описания:
 * у строки с `estPerChar` — знаки × секунды на знак, иначе `estSeconds` на шаг.
 */
export async function estimateSteps(pool: pg.Pool | null, lp: LoadedPipeline, shapes: StepShape[]): Promise<Estimate> {
  const { estSeconds, estPerChar } = lp.pipeline
  const manifest = (s: StepShape): number => (estPerChar !== undefined && s.units !== null ? ceilSeconds(estPerChar * s.units) : estSeconds)
  const rates = new Map<string, { perUnit: number | null; perStep: number | null; n: number }>()
  // Команды клиента (шаг 9д) — разные программы под одним именем: медиана по ним ничего не значит, верим оценке клиента.
  if (pool && !lp.command) {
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
    if (secs === null) return manifest(s)
    fromHistory++
    return Math.max(1, Math.ceil(secs))
  })
  const all = fromHistory === shapes.length && shapes.length > 0
  return { perStep, basis: all ? 'history' : 'manifest', samples: all ? [...rates.values()].reduce((a, r) => a + r.n, 0) : 0 }
}

/**
 * Оценка до запуска: секунды карты по шагам и отпечаток того, что будет запущено. Программе карта не нужна (шаг 10) —
 * цена ноль: кредит — это секунда карты. `perStep` остаётся: столько программа пойдёт на часах.
 */
export async function quoteRun(pool: pg.Pool | null, config: Config, lp: LoadedPipeline, req: NewRun, fsMeta?: FsMeta): Promise<Price & { perStep: number[] }> {
  const base = makeQuote(lp.pipeline, req, fsMeta, runnableHash(lp))
  const input: RunInput = { pipeline: lp.pipeline.id, params: req.params ?? {}, items: req.items ?? [], vary: req.vary ?? null, save: req.save ?? null, ...(fsMeta && Object.keys(fsMeta).length ? { fsMeta } : {}) }
  const est = await estimateSteps(pool, lp, await shapeSteps(config, lp, input))
  const seconds = est.perStep.reduce((a, b) => a + b, 0)
  const card = needsCard(lp.pipeline) ? seconds : 0
  return { ...base, credits: card, seconds: card, basis: est.basis, samples: est.samples, perStep: est.perStep }
}
