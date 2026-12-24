// Запуск воркера отдельным процессом: `npm run worker`.
// Отдельный процесс нарочно: его убивают в тестах (kill -9), а сервер при этом продолжает отвечать.
import { hostname } from 'node:os'
import { createPool, migrateUntilReady, WORKER_APP } from './db.ts'
import { loadConfig } from './config.ts'
import { loadPipelines } from './pipelines.ts'
import { executeRun } from './execute.ts'
import { ComfyClient, ComfyUnreachable, comfyReady } from './providers/comfy.ts'
import { COMMAND_ID } from './profiles.ts'
import { workerLoop } from './worker.ts'
import { MemoryShort, RunPaused, commandReadiness, gateHold, gateReadiness, memoryShortage } from './executor.ts'
import { startTelemetry } from './telemetry.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl, WORKER_APP)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message))
await migrateUntilReady(pool)
const catalog = await loadPipelines(config.pipelinesDir, config.minePipelinesDir)

const owner = process.env.WORKER_NAME ?? `${hostname()}:${process.pid}`
// Шаг 8: трассы прогонов и метрики шагов — только если задан OTEL_EXPORTER_OTLP_ENDPOINT; иначе null и ничего не грузится.
const telemetry = await startTelemetry('sepia-worker', { instance: owner })
// WORK_MS — «работа-заглушка» шага 1: тестам очереди нужен воркер, который не ходит в ComfyUI.
const stubMs = process.env.WORK_MS === undefined ? null : Number(process.env.WORK_MS)
const log = (m: string) => console.log(`[${owner}] ${m}`)

const stop = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop.abort())

console.log(`воркер ${owner}: аренда ${config.leaseSeconds} с, ${stubMs === null ? `ComfyUI ${config.comfyUrl}` : `заглушка ${stubMs} мс`}`)
await workerLoop(pool, {
  owner,
  leaseSeconds: config.leaseSeconds,
  idleMs: 1000,
  exclusive: process.env.EXCLUSIVE !== '0', // одна карта — один прогон; 0 — только для тестов очереди
  stop: stop.signal,
  // Готовность и «Играю» — из строки executors, пока gate жив; молчит — прежняя прямая проверка. ComfyUI воркер не трогает.
  // Шаг 9в: готовность — по виду исполнителя прогона, который возьмём следующим: прогону-команде ComfyUI не нужен.
  ...(stubMs === null ? {
    ready: (next: { pipelineId: string; vramGb?: number } | null) => {
      if (next?.pipelineId === COMMAND_ID) return commandReadiness(pool, config.executorName, config.gate.staleMs, next.vramGb ?? 0)
      const p = catalog.items.get(next?.pipelineId ?? '')?.pipeline
      return p?.runner
        ? commandReadiness(pool, config.executorName, config.gate.staleMs, p.vramGb) // команде — память карты, а не ComfyUI
        : gateReadiness(pool, config.executorName, config.gate.staleMs, () => comfyReady(config.comfyUrl))
    },
    waiting: (e: unknown) => (e instanceof MemoryShort ? { reason: e.message, event: 'run.waiting_memory' as const }
      : e instanceof ComfyUnreachable || e instanceof RunPaused ? e.message : null),
  } : {}),
  log,
  work:
    stubMs === null
      ? (lease, alive, stopping) => executeRun({ pool, config, catalog, comfy: new ComfyClient(config.comfyUrl, config.comfyPollMs), log, pause: () => gateHold(pool, config.executorName, config.gate.staleMs), memory: (gb, after, halt) => memoryShortage(pool, config.executorName, config.gate.staleMs, gb, after, halt), shutdown: stop.signal, stop: stopping }, lease, alive)
      : async () => { if (stubMs) await new Promise((r) => setTimeout(r, stubMs)) },
})
await telemetry?.shutdown() // дослать последние спаны: без этого трасса прогона, на котором остановили, оборвётся
await pool.end()
// Коллектор лежит — экспортёр ещё с полминуты повторяет отправку и держит процесс живым (замерено 05.12). Всё своё уже
// закрыто, поэтому с телеметрией выходим сами; без неё процесс, как и раньше, выходит, когда делать нечего.
if (telemetry) process.exit(0)
