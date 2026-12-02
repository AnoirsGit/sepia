// sepia-gate: долгоживущий процесс, по одному на машину с картой (шаг 3). `npm run gate`.
//
// Что делает: поднимает ComfyUI, когда есть работа (служба sepia-comfy, не дочерний процесс), гасит по лестнице
// простоя, держит один websocket к ComfyUI, пишет строку `executors`. Воркер его не заменяет и от него не зависит:
// воркера можно убить (kill -9), ComfyUI от этого не падает; gate молчит — воркер проверяет ComfyUI сам.
import { hostname } from 'node:os'
import { dirname } from 'node:path'
import pg from 'pg'
import { createPool, migrateUntilReady } from './db.ts'
import { loadConfig } from './config.ts'
import { publishOffline } from './executor.ts'
import { newMemory, tick, type GateIO } from './gate.ts'
import { ComfyLive, comfyHttp, dbStore, progressNotifier, systemdUnit } from './gate-io.ts'

const config = loadConfig()
const name = config.executorName
const log = (m: string) => console.log(`[gate ${name}] ${m}`)

const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message))
await migrateUntilReady(pool)

// Один gate на машину: сессионная блокировка живёт, пока жив процесс (умрёт — база снимет сама). Второй выходит с кодом 0,
// чтобы systemd (Restart=on-failure) не крутил его по кругу.
const lock = new pg.Client({ connectionString: config.databaseUrl })
await lock.connect()
const { rows } = await lock.query<{ got: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS got', [`sepia-gate:${name}`])
if (!rows[0]!.got) {
  log('другой sepia-gate уже работает на этой машине — выхожу')
  await lock.end()
  await pool.end()
  process.exit(0)
}

const port = Number(new URL(config.comfyUrl).port || 80)
const live = new ComfyLive(config.comfyUrl, progressNotifier(pool, log), log)
const unit = systemdUnit(config.gate.unit)
const comfy = comfyHttp(config.comfyUrl, port, undefined, process.env.COMFY_DIR ?? dirname(config.modelsRoot))
const io: GateIO = {
  now: Date.now,
  log,
  store: dbStore(pool, name),
  unit,
  comfy: {
    free: comfy.free,
    probe: async () => { const v = await comfy.probe(); live.ensure(v.up); return v },
  },
}

const stop = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop.abort())
const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); stop.signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true }) })

log(`старт: ComfyUI ${config.comfyUrl}, служба ${config.gate.unit}, на ${hostname()}; /free через ${config.gate.freeAfterMs / 60000} мин, стоп через ${config.gate.stopAfterMs / 60000} мин`)
const mem = newMemory(Date.now())
let lastLine = ''
while (!stop.signal.aborted) {
  try {
    const d = await tick(io, mem, config.gate)
    const line = `${d.state}: ${d.reason}`
    if (line !== lastLine) { log(line); lastLine = line } // одна строка на смену, не на оборот
  } catch (e) {
    log(`оборот не удался: ${e instanceof Error ? e.message : e}`) // база моргнула — следующий оборот попробует снова
  }
  await sleep(config.gate.tickMs)
}
live.close()
await publishOffline(pool, name).catch(() => {})
await lock.end()
await pool.end()
