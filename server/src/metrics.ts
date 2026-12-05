// Шаг 8. Метрики sepia — все имена в одном файле. Метрика говорит, ЧТО стало (сколько карты ушло, сколько упало),
// трасса — ГДЕ (урок 07, п. 1). Метки — только с малым числом значений: пайплайн, вид сбоя, состояние. Номера прогона в
// метках нет и не будет: каждый прогон стал бы отдельным рядом во времени, база метрик пухла бы без пользы, а для
// одного прогона есть трасса.
//
// Имена — по семантическим конвенциям, где они есть: память карты — `hw.gpu.memory.*` (конвенции оборудования),
// вид сбоя — `error.type`. Своё — с префиксом `sepia.`. Единицы — в `unit`, не в имени (`s`, `By`, `{job}`).
// Отступление от конвенций одно: у gate все приборы — датчики (gauge), хотя память в конвенциях — UpDownCounter.
// Датчик показывает только то, что увидели в этот раз (telemetry.ts), и ряд памяти пропадает, пока ComfyUI молчит, а
// не тянет старое число. В Prometheus оба вида — один и тот же gauge.
import { metrics } from '@opentelemetry/api'
import type { BatchObservableResult, Counter, Histogram, MeterProvider } from '@opentelemetry/api'
import type { ComfyJob, ExecutorState, Failure } from '../../shared/types.ts'

interface StepInstruments { gpu: Histogram; failures: Counter; credits: Counter }

// Приборы привязаны к провайдеру, который был включён, когда их создали: без SDK это пустышки. Поэтому они создаются
// заново, если провайдер сменился (тест включил телеметрию), а не один раз при загрузке модуля.
let step: { mp: MeterProvider; i: StepInstruments } | null = null
function stepInstruments(): StepInstruments {
  const mp = metrics.getMeterProvider()
  if (step?.mp !== mp) {
    const m = mp.getMeter('sepia')
    step = {
      mp,
      i: {
        // Корзины — под секунды карты: шаг апскейла — секунда, ролик SeedVR2 — десятки минут.
        gpu: m.createHistogram('sepia.step.gpu.duration', {
          unit: 's', description: 'Секунды карты на шаг — по отметкам ComfyUI, без ожидания в очереди',
          advice: { explicitBucketBoundaries: [1, 2, 5, 10, 20, 30, 60, 120, 300, 600, 1200, 3600] },
        }),
        failures: m.createCounter('sepia.step.failures', { unit: '{step}', description: 'Упавшие шаги и шаги с неизвестным исходом — по виду сбоя (FAILURES, шаг 6)' }),
        credits: m.createCounter('sepia.credits.spent', { unit: '{credit}', description: 'Списанные кредиты: 1 кредит — секунда карты, вверх до целой по каждому шагу' }),
      },
    }
  }
  return step.i
}

/**
 * Шаг записан с итогом — отметить в метриках. Зовётся только после записи, которая прошла: не прошла — шагом владеет
 * другой воркер, и это его счёт. `measured` — false, если секунды неизвестны (файл подобран после перезапуска ComfyUI).
 * Кредиты — ровно столько, сколько списала база: `Math.ceil` от секунд шага, как в `writeStep`.
 */
export function recordStep(pipelineId: string, status: string, gpuSeconds: number, failure: Failure | null, measured = true): void {
  const i = stepInstruments()
  const base = { 'sepia.pipeline.id': pipelineId }
  if (measured && (status === 'succeeded' || status === 'failed' || status === 'cancelled')) i.gpu.record(gpuSeconds, { ...base, 'sepia.step.status': status })
  if (failure) i.failures.add(1, { ...base, 'error.type': failure })
  const credits = Math.ceil(gpuSeconds)
  if (credits > 0) i.credits.add(credits, base)
}

/** Что gate знает о карте после последнего оборота. */
export interface GateSnapshot {
  state: ExecutorState
  up: boolean // ComfyUI отвечает: без этого память и очередь неизвестны, и мы их не пишем (а не пишем нули)
  vramUsedMb: number | null
  vramTotalMb: number | null
  queue: ComfyJob[]
}

/** Состояния, которые публикует сам gate. `offline` видит только сервер, когда gate молчит, — gate его не пишет. */
const GATE_STATES: ExecutorState[] = ['ready', 'starting', 'sleeping', 'held', 'external', 'failed']
const MiB = 1024 * 1024

/**
 * Метрики gate — наблюдаемые датчики: SDK сам спрашивает последний снимок, когда пора отправлять, а gate ничего не
 * считает лишний раз. Состояние — как `hw.status` в конвенциях: по ряду на каждое состояние, 1 у текущего, 0 у
 * остальных. Возвращает «снять наблюдение».
 */
export function observeGate(read: () => GateSnapshot | null): () => void {
  const m = metrics.getMeter('sepia')
  const used = m.createObservableGauge('hw.gpu.memory.usage', { unit: 'By', description: 'Память карты занята — по ComfyUI (/system_stats), всеми процессами' })
  const limit = m.createObservableGauge('hw.gpu.memory.limit', { unit: 'By', description: 'Память карты всего' })
  const queue = m.createObservableGauge('sepia.comfy.queue.size', { unit: '{job}', description: 'Задачи в очереди ComfyUI: идёт или ждёт, наша или чужая' })
  const status = m.createObservableGauge('sepia.executor.status', { unit: '1', description: 'Состояние исполнителя (gate): 1 — текущее' })
  const observe = (r: BatchObservableResult) => {
    const s = read()
    if (!s) return // gate ещё не сделал ни одного оборота
    for (const st of GATE_STATES) r.observe(status, st === s.state ? 1 : 0, { 'sepia.executor.state': st })
    if (!s.up) return
    const gpu = { 'hw.id': 'gpu0' } // ComfyUI отдаёт первую карту; на этом ПК она одна
    if (s.vramUsedMb != null) r.observe(used, s.vramUsedMb * MiB, gpu)
    if (s.vramTotalMb != null) r.observe(limit, s.vramTotalMb * MiB, gpu)
    for (const state of ['running', 'pending'] as const) {
      for (const source of ['sepia', 'foreign'] as const) {
        const n = s.queue.filter((j) => j.status === state && (j.source === 'sepia') === (source === 'sepia')).length
        r.observe(queue, n, { 'sepia.job.state': state, 'sepia.job.source': source })
      }
    }
  }
  const all = [used, limit, queue, status]
  m.addBatchObservableCallback(observe, all)
  return () => m.removeBatchObservableCallback(observe, all)
}
