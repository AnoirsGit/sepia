// Запуск сервера. Недоступная база не роняет его: /health честно скажет db: 'down'.
import { buildApp } from './app.ts'
import { listenAll } from './listen.ts'
import { loadConfig } from './config.ts'
import { createPool, migrate } from './db.ts'
import { loadPipelines } from './pipelines.ts'

const config = loadConfig()
const catalog = await loadPipelines(config.pipelinesDir)
for (const problem of catalog.problems) console.warn(problem)
console.log(`пайплайнов загружено: ${catalog.items.size}`)

const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message)) // без этого pg может уронить процесс
try {
  console.log((await migrate(pool)) ? 'схема базы применена' : 'схема базы уже на месте')
} catch (e) {
  console.warn('база недоступна, работаем без неё:', e instanceof Error ? e.message : e)
}

const app = buildApp({ config, catalog, pool })
const servers = await listenAll(app, config.hosts, config.port)
if (servers.length === 0) {
  console.error('ни один адрес не поднялся, выхожу')
  process.exit(1)
}
for (const srv of servers) console.log(`sepia: http://${(srv.address() as { address: string }).address}:${config.port}`)
