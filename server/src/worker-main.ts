// Запуск воркера отдельным процессом: `npm run worker`.
// Отдельный процесс нарочно: его убивают в тестах (kill -9), а сервер при этом продолжает отвечать.
import { hostname } from 'node:os'
import { createPool, migrateUntilReady } from './db.ts'
import { loadConfig } from './config.ts'
import { loadPipelines } from './pipelines.ts'
import { executeRun } from './execute.ts'
import { ComfyClient, ComfyUnreachable, comfyReady } from './providers/comfy.ts'
import { workerLoop } from './worker.ts'
import { RunPaused, gateHold, gateReadiness } from './executor.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message))
await migrateUntilReady(pool)
const catalog = await loadPipelines(config.pipelinesDir, config.minePipelinesDir)

const owner = process.env.WORKER_NAME ?? `${hostname()}:${process.pid}`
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
  ...(stubMs === null ? {
    ready: () => gateReadiness(pool, config.executorName, config.gate.staleMs, () => comfyReady(config.comfyUrl)),
    waiting: (e: unknown) => (e instanceof ComfyUnreachable || e instanceof RunPaused ? e.message : null),
  } : {}),
  log,
  work:
    stubMs === null
      ? (lease, alive, stopping) => executeRun({ pool, config, catalog, comfy: new ComfyClient(config.comfyUrl, config.comfyPollMs), log, pause: () => gateHold(pool, config.executorName, config.gate.staleMs), stop: stopping }, lease, alive)
      : async () => { if (stubMs) await new Promise((r) => setTimeout(r, stubMs)) },
})
await pool.end()
