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
import { COMMAND_ID } from './profiles.ts'
import { loadPipelines } from './pipelines.ts'
import { publishOffline } from './executor.ts'
import { newMemory, tick, type GateIO } from './gate.ts'
import { ComfyLive, comfyHttp, dbStore, gpuMemory, progressNotifier, systemdUnit } from './gate-io.ts'
import { startTelemetry } from './telemetry.ts'
import { observeGate, type GateSnapshot } from './metrics.ts'
import { needsCard } from '../../shared/tasks.ts'

const config = loadConfig()
const name = config.executorName
const log = (m: string) => console.log(`[gate ${name}] ${m}`)

const pool = createPool(config.databaseUrl)
pool.on('error', (e) => console.warn('соединение с базой оборвалось:', e.message))
await migrateUntilReady(pool)

const stop = new AbortController()
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => stop.abort())
const sleep = (ms: number) => new Promise<void>((r) => { const t = setTimeout(r, ms); stop.signal.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true }) })

// Один gate на машину: сессионная блокировка живёт, пока живо соединение (процесс умрёт — база снимет её сама). Второй
// выходит с кодом 0, чтобы systemd (Restart=on-failure) не крутил его по кругу.
// Соединение может оборваться и при живом процессе — перезапуск PostgreSQL (05.12). Тогда замок снят, и его надо взять
// снова; без обработчика 'error' такой обрыв ронял весь gate, и ComfyUI оставался без лестницы простоя.
let lock: pg.Client | null = null
async function takeLock(): Promise<boolean> {
  const c = new pg.Client({ connectionString: config.databaseUrl, connectionTimeoutMillis: 5000 })
  const lost = (why: string) => { if (lock !== c) return; lock = null; log(`замок gate потерян: ${why}`); void relock() }
  c.on('error', (e) => lost(e.message))
  c.on('end', () => lost('соединение закрыто'))
  try {
    await c.connect()
    const { rows } = await c.query<{ got: boolean }>('SELECT pg_try_advisory_lock(hashtext($1)) AS got', [`sepia-gate:${name}`])
    if (!rows[0]!.got) { await c.end().catch(() => {}); return false }
    lock = c
    return true
  } catch (e) {
    await c.end().catch(() => {})
    throw e
  }
}
let relocking = false
async function relock(): Promise<void> {
  if (relocking) return
  relocking = true
  // База поднимается секунды: пробуем с растущей паузой. Пока замка нет, обороты идут — пул переподключается сам.
  for (let wait = 500; !stop.signal.aborted; wait = Math.min(wait * 2, 10_000)) {
    try {
      if (await takeLock()) { log('замок снова взят'); break }
      log('замок занял другой sepia-gate — выхожу')
      stop.abort()
      break
    } catch {
      await sleep(wait)
    }
  }
  relocking = false
}
if (!(await takeLock())) {
  log('другой sepia-gate уже работает на этой машине — выхожу')
  await pool.end()
  process.exit(0)
}

const port = Number(new URL(config.comfyUrl).port || 80)
const live = new ComfyLive(config.comfyUrl, progressNotifier(pool, log), log)
const unit = systemdUnit(config.gate.unit)
const comfy = comfyHttp(config.comfyUrl, port, undefined, process.env.COMFY_DIR ?? dirname(config.modelsRoot))
// Шаг 8: метрики карты — только если задан OTEL_EXPORTER_OTLP_ENDPOINT. Снимок — то, что gate и так узнал за оборот:
// отвечает ли ComfyUI (probe) и что опубликовано в `executors` (состояние, память, очередь). Лишних вызовов ComfyUI нет.
const telemetry = await startTelemetry('sepia-gate', { attributes: { 'sepia.executor': name } })
let snapshot: GateSnapshot | null = null
let comfyUp = false
const unobserve = telemetry ? observeGate(() => snapshot) : null
// Шаг 9в: спрос на карту gate делит по исполнителю — какие пайплайны запускают программу (`runner`), а не граф ComfyUI.
// Каталог читается при старте, как у воркера: новый пайплайн-команда — перезапуск обоих.
const catalog = await loadPipelines(config.pipelinesDir, config.minePipelinesDir)
// Команды клиента (шаг 9д) в каталоге не лежат, но и они — программы.
const runners = [...catalog.items.values()].map((lp) => lp.pipeline).filter((p) => p.runner)
const commands = [COMMAND_ID, ...runners.map((p) => p.id)]
const store = dbStore(pool, name, commands, runners.filter((p) => !needsCard(p)).map((p) => p.id))
const io: GateIO = {
  now: Date.now,
  log,
  store: { ...store, publish: async (p) => { snapshot = { state: p.state, up: comfyUp, vramUsedMb: p.vramUsedMb, vramTotalMb: p.vramTotalMb, queue: p.queue }; await store.publish(p) } },
  unit,
  gpu: { memory: () => gpuMemory() }, // шаг 9в: память карты знает и тогда, когда ComfyUI спит
  comfy: {
    free: comfy.free,
    probe: async () => {
      try {
        const v = await comfy.probe()
        comfyUp = v.up
        live.ensure(v.up)
        return v
      } catch (e) {
        comfyUp = false
        throw e
      }
    },
  },
}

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
unobserve?.()
await telemetry?.shutdown()
await publishOffline(pool, name).catch(() => {})
const held = lock as pg.Client | null
lock = null // своё закрытие — не потеря замка
await held?.end().catch(() => {})
await pool.end()
if (telemetry) process.exit(0) // повторы отправки в лежащий коллектор держали бы процесс ещё полминуты (как у воркера)
