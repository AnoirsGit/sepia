// Запуск воркера отдельным процессом: `npm run worker -w server`.
// Отдельный процесс нарочно: его убивают в тестах (kill -9), а сервер при этом продолжает отвечать.
import { hostname } from 'node:os'
import { createPool, migrateUntilReady } from './db.ts'
import { loadConfig } from './config.ts'
import { workerLoop } from './worker.ts'

const config = loadConfig()
const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message))
await migrateUntilReady(pool)

const owner = process.env.WORKER_NAME ?? `${hostname()}:${process.pid}`
// Шаг 1: шаги ещё не выполняются. WORK_MS — сколько «работает» прогон: тестам нужно время, чтобы убить воркер посреди.
const workMs = Number(process.env.WORK_MS ?? 0)

const stop = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop.abort())

console.log(`воркер ${owner}: аренда ${config.leaseSeconds} с`)
await workerLoop(pool, {
  owner,
  leaseSeconds: config.leaseSeconds,
  idleMs: 1000,
  stop: stop.signal,
  log: (m) => console.log(`[${owner}] ${m}`),
  work: async () => {
    if (workMs) await new Promise((r) => setTimeout(r, workMs))
  },
})
await pool.end()
