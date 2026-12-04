// Запуск сервера. Недоступная база не роняет его: /health честно скажет db: 'down', /ready ответит 503.
import { buildApp } from './app.ts'
import { listenAll } from './listen.ts'
import { loadConfig } from './config.ts'
import { createPool, migrateUntilReady } from './db.ts'
import { loadPipelines } from './pipelines.ts'
import { LiveHub, listenProgress } from './live.ts'
import { EventBell, listenEvents } from './eventstream.ts'

const config = loadConfig()
const catalog = await loadPipelines(config.pipelinesDir, config.minePipelinesDir)
for (const problem of catalog.problems) console.warn(problem)
console.log(`пайплайнов загружено: ${catalog.items.size}`)

const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message)) // без этого pg может уронить процесс
// Схема применяется в фоне, пока база не ответит: сервер при этом уже отвечает, а /ready — 503.
void migrateUntilReady(pool)

// Проценты задач приходят от sepia-gate через NOTIFY; сервер к ComfyUI не ходит.
const live = new LiveHub()
listenProgress(config.databaseUrl, live)

// Звонок «у прогона новое событие»: одно соединение LISTEN на все открытые потоки (шаг 4б).
const bell = new EventBell()
listenEvents(config.databaseUrl, bell)

const app = buildApp({ config, catalog, pool, live, bell, civitaiToken: process.env.CIVITAI_TOKEN })
const servers = await listenAll(app, config.hosts, config.port)
if (servers.length === 0) {
  console.error('ни один адрес не поднялся, выхожу')
  process.exit(1)
}
for (const srv of servers) console.log(`sepia: http://${(srv.address() as { address: string }).address}:${config.port}`)
