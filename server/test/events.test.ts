// Шаг 4б: поток событий, который не теряет события (docs/steps/04b-event-stream.md).
// Три вопроса «Ответь себе»: обрыв связи, два писателя сразу, прогресс мимо базы.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { addEvent, createRun, markComfyBack, markWaitingComfy } from '../src/runs.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { LiveHub } from '../src/live.ts'
import { EventBell, listenEvents } from '../src/eventstream.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
const closers: Array<() => Promise<unknown>> = []
const streams = new Set<AbortController>() // открытые потоки: упавший тест не должен оставить соединение и подвесить выход
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-events-'))
})
after(async () => {
  for (const s of streams) s.abort()
  for (const c of closers.reverse()) await c().catch(() => {})
  await db?.drop()
})

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms
  while (!(await ok())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(5) }
}
const newRun = async () => {
  await db!.pool.query("UPDATE runs SET status = 'failed' WHERE status = 'queued'") // прежние прогоны не должны получать «ComfyUI не отвечает»
  return createRun(db!.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] }, 600)
}
const idsInDb = async (runId: string) => (await db!.pool.query<{ id: string }>('SELECT id FROM events WHERE run_id = $1 ORDER BY id', [runId])).rows.map((r) => Number(r.id))
/** Читатель с курсором, как в уроке: «всё после номера N». */
const readAfter = async (runId: string, cursor: number) =>
  (await db!.pool.query<{ id: string }>('SELECT id FROM events WHERE run_id = $1 AND id > $2 ORDER BY id', [runId, cursor])).rows.map((r) => Number(r.id))

/** Писатель с открытой транзакцией. Тест упал посередине — транзакция всё равно откатится и соединение вернётся в пул. */
async function inTx<T>(fn: (c: import('pg').PoolClient, commit: () => Promise<void>) => Promise<T>): Promise<T> {
  const c = await db!.pool.connect()
  let open = true
  await c.query('BEGIN')
  try {
    return await fn(c, async () => { await c.query('COMMIT'); open = false })
  } finally {
    if (open) await c.query('ROLLBACK').catch(() => {})
    c.release()
  }
}

/** Сервер на настоящем порту: поток нельзя проверить через inject — он ждёт конца ответа. */
async function server(opts: { bell?: boolean; live?: LiveHub; pollMs?: number } = {}) {
  // Порт выдаёт система, поэтому имя хоста разрешаем без порта (проверка Host — защита от DNS rebinding).
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', SEPIA_ALLOWED_HOSTS: '127.0.0.1' })
  let bell: EventBell | undefined
  if (opts.bell) {
    bell = new EventBell()
    const l = listenEvents(db!.url, bell, () => {})
    closers.push(l.close)
    await l.ready
  }
  const app = buildApp({ config, catalog, pool: db!.pool, live: opts.live, bell, eventsPollMs: opts.pollMs ?? 20 })
  await app.listen({ port: 0, host: '127.0.0.1' })
  closers.push(async () => { app.server.closeAllConnections(); await app.close() })
  const port = (app.server.address() as { port: number }).port
  return `http://127.0.0.1:${port}`
}

interface Block { id: string | null; event: string; data: any }
/** Клиент потока: читает блоки `id / event / data`, как EventSource. `drop()` рвёт связь. */
async function listen(url: string, headers: Record<string, string> = {}) {
  const ctl = new AbortController()
  streams.add(ctl)
  const res = await fetch(url, { headers, signal: ctl.signal })
  const blocks: Block[] = []
  const done = (async () => {
    if (!res.ok || !res.body) return
    const dec = new TextDecoder()
    let buf = ''
    try {
      for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
        buf += dec.decode(chunk, { stream: true })
        for (let cut = buf.indexOf('\n\n'); cut >= 0; cut = buf.indexOf('\n\n')) {
          const raw = buf.slice(0, cut)
          buf = buf.slice(cut + 2)
          const b: Block = { id: null, event: 'message', data: null }
          let has = false
          for (const line of raw.split('\n')) {
            if (line.startsWith('id: ')) b.id = line.slice(4)
            else if (line.startsWith('event: ')) b.event = line.slice(7)
            else if (line.startsWith('data: ')) { b.data = JSON.parse(line.slice(6)); has = true }
          }
          if (has) blocks.push(b)
        }
      }
    } catch { /* связь порвали мы сами */ }
  })()
  return { res, blocks, drop: async () => { ctl.abort(); streams.delete(ctl); await done } }
}
const numbered = (blocks: Block[]) => blocks.filter((b) => b.id !== null).map((b) => Number(b.id))

test('два писателя: событие с меньшим номером не может стать видимым позже события с большим', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  let cursor = Math.max(...(await idsInDb(run.id)))
  const seen: number[] = []
  const read = async () => { const got = await readAfter(run.id, cursor); seen.push(...got); if (got.length) cursor = got.at(-1)! }

  // Писатель А открыл транзакцию, записал событие (номер уже выдан) и ещё не закоммитил.
  let bDone = false
  let b: Promise<void> = Promise.resolve()
  let waited = true
  await inTx(async (a, commit) => {
    await addEvent(a, run.id, 'run.claimed', { from: 'А' })
    // Писатель Б пишет событие того же прогона одной командой. Без замка строки прогона он закоммитился бы сразу —
    // с номером больше, чем у А, и читатель ушёл бы курсором дальше события А.
    b = addEvent(db!.pool, run.id, 'run.comfy_back', { from: 'Б' }).then(() => { bDone = true })
    await sleep(150)
    await read() // читатель заглянул ровно в этот момент
    waited = !bDone
    await commit()
  })
  await b
  await read()
  assert.equal(waited, true, 'второй писатель ждёт, пока первый закоммитит')
  assert.deepEqual(seen, (await idsInDb(run.id)).slice(1), 'читатель с курсором получил оба события, по порядку')
})

test('номер события выдаётся после замка: кто ждал замок, получает номер больше', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  let b: Promise<void> = Promise.resolve()
  await inTx(async (a, commit) => {
    await a.query('UPDATE runs SET updated_at = now() WHERE id = $1', [run.id]) // А держит строку прогона, события ещё не писал
    b = addEvent(db!.pool, run.id, 'run.comfy_back', { from: 'Б' })
    await sleep(100)
    await addEvent(a, run.id, 'run.claimed', { from: 'А' })
    await commit()
  })
  await b
  const rows = (await db.pool.query<{ from: string }>("SELECT payload->>'from' AS from FROM events WHERE run_id = $1 AND payload ? 'from' ORDER BY id", [run.id])).rows.map((r) => r.from)
  assert.deepEqual(rows, ['А', 'Б'])
})

test('массовая запись «ComfyUI не отвечает» тоже ждёт замка строки прогона', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  let done = false
  let waited = true
  let b: Promise<void> = Promise.resolve()
  await inTx(async (a, commit) => {
    await addEvent(a, run.id, 'run.cancel_requested', { from: 'А' })
    b = markWaitingComfy(db!.pool, new Date()).then(() => { done = true })
    await sleep(150)
    waited = !done
    await commit()
  })
  await b
  assert.equal(waited, true, 'пока сервер пишет событие прогона, воркер со своим событием ждёт')
  const types = (await db.pool.query<{ type: string }>('SELECT type FROM events WHERE run_id = $1 ORDER BY id', [run.id])).rows.map((r) => r.type)
  assert.deepEqual(types, ['run.queued', 'run.cancel_requested', 'run.waiting_comfy'])
  // И обратная запись — «вернулся» — под тем же замком.
  let back = false
  let d: Promise<void> = Promise.resolve()
  await inTx(async (c, commit) => {
    await c.query('UPDATE runs SET updated_at = now() WHERE id = $1', [run.id])
    d = markComfyBack(db!.pool).then(() => { back = true })
    await sleep(100)
    waited = !back
    await commit()
  })
  await d
  assert.equal(waited, true, '«вернулся» тоже ждёт')
})

test('поток: события из двух мест сразу и обрыв связи — ни пропуска, ни повтора', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const base = await server({ bell: true })
  const run = await newRun()
  const url = `${base}/api/runs/${run.id}/events`

  let first = await listen(`${url}?afterId=0`)
  assert.equal(first.res.status, 200)
  assert.match(first.res.headers.get('content-type') ?? '', /text\/event-stream/)

  // Два писателя: «сервер» держит транзакцию открытой случайное время, «воркер» пишет одной командой;
  // третий — массовая запись «не отвечает / вернулся», как делает воркер без работы.
  const jitter = () => sleep(Math.random() * 6)
  const serverWrites = (async () => {
    for (let i = 0; i < 30; i++) {
      await inTx(async (c, commit) => {
        await c.query('UPDATE runs SET updated_at = now() WHERE id = $1', [run.id])
        await addEvent(c, run.id, 'run.cancel_requested', { n: i, from: 'сервер' })
        await jitter()
        await commit()
      })
      await jitter()
    }
  })()
  const workerWrites = (async () => {
    for (let i = 0; i < 30; i++) { await addEvent(db!.pool, run.id, 'run.claimed', { n: i, from: 'воркер' }); await jitter() }
  })()
  const bulkWrites = (async () => {
    for (let i = 0; i < 10; i++) { await markWaitingComfy(db!.pool, new Date()); await jitter(); await markComfyBack(db!.pool); await jitter() }
  })()

  // Связь рвётся посреди записи.
  await until('первые 15 событий', () => first.blocks.length >= 15)
  await first.drop()
  const got = numbered(first.blocks)
  await sleep(40) // события продолжают писаться, пока клиента нет
  // Браузер переподключается сам и присылает номер последнего события заголовком.
  const second = await listen(`${url}?afterId=0`, { 'Last-Event-ID': String(got.at(-1)) })
  await Promise.all([serverWrites, workerWrites, bulkWrites])
  const all = await idsInDb(run.id)
  await until('поток догнал базу', () => got.length + second.blocks.length >= all.length)
  await sleep(60) // лишнего не придёт
  await second.drop()
  got.push(...numbered(second.blocks))

  assert.ok(all.length >= 61, `в базе ${all.length} событий`)
  assert.deepEqual(got, all, 'получено ровно то, что в базе: в том же порядке, без пропусков и повторов')
  // Данные события — как в GET /runs/:id: тот же номер, тип и прогон.
  const sample = second.blocks.at(-1)!
  assert.equal(sample.data.id, Number(sample.id))
  assert.equal(sample.data.runId, run.id)
  assert.equal(sample.data.type, sample.event)
})

test('поток: Last-Event-ID главнее afterId; после номера N приходят только события после N', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const base = await server()
  const run = await newRun()
  for (let i = 0; i < 4; i++) await addEvent(db.pool, run.id, 'run.claimed', { n: i })
  const all = await idsInDb(run.id) // run.queued + четыре
  const url = `${base}/api/runs/${run.id}/events`

  const byQuery = await listen(`${url}?afterId=${all[2]}`)
  await until('два события', () => byQuery.blocks.length >= 2)
  await sleep(50)
  await byQuery.drop()
  assert.deepEqual(numbered(byQuery.blocks), all.slice(3))

  const byHeader = await listen(`${url}?afterId=0`, { 'Last-Event-ID': String(all[3]) })
  await until('одно событие', () => byHeader.blocks.length >= 1)
  await sleep(50)
  await byHeader.drop()
  assert.deepEqual(numbered(byHeader.blocks), all.slice(4))

  // Всё уже получено — поток открыт и молчит, а новое событие приходит без переподключения.
  const tail = await listen(`${url}?afterId=${all.at(-1)}`)
  await sleep(60)
  assert.equal(tail.blocks.length, 0)
  await addEvent(db.pool, run.id, 'run.comfy_back', {})
  await until('новое событие', () => tail.blocks.length === 1)
  await tail.drop()
  assert.equal(tail.blocks[0]!.event, 'run.comfy_back')
})

test('поток: кривой номер — 400, нет прогона — 404', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const base = await server()
  const run = await newRun()
  const url = `${base}/api/runs/${run.id}/events`
  for (const bad of [`${url}?afterId=abc`, `${url}?afterId=-1`, `${url}?afterId=1.5`]) {
    const r = await fetch(bad)
    assert.equal(r.status, 400, bad)
    assert.equal((await r.json()).error, 'bad_cursor')
  }
  const byHeader = await fetch(url, { headers: { 'Last-Event-ID': 'x17' } })
  assert.equal(byHeader.status, 400)
  await byHeader.body?.cancel()
  const miss = await fetch(`${base}/api/runs/00000000-0000-4000-8000-000000000000/events`)
  assert.equal(miss.status, 404)
  await miss.body?.cancel()
})

test('поток без звонка: события доходят опросом; со звонком — раньше опроса', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  const last = (await idsInDb(run.id)).at(-1)!

  const polled = await listen(`${await server({ pollMs: 25 })}/api/runs/${run.id}/events?afterId=${last}`)
  await addEvent(db.pool, run.id, 'run.claimed', { n: 1 })
  await until('событие пришло опросом', () => polled.blocks.length === 1, 2000)
  await polled.drop()

  // Опрос раз в минуту: событие может прийти вовремя только по звонку из базы (NOTIFY при коммите).
  const rung = await listen(`${await server({ bell: true, pollMs: 60_000 })}/api/runs/${run.id}/events?afterId=${last}`)
  await until('догнал первое', () => rung.blocks.length === 1, 2000)
  await addEvent(db.pool, run.id, 'run.claimed', { n: 2 })
  await until('событие пришло по звонку', () => rung.blocks.length === 2, 2000)
  await rung.drop()
})

test('прогресс идёт в поток мимо базы: без номера, только своему прогону, после обрыва не повторяется', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const hub = new LiveHub()
  const base = await server({ live: hub })
  const run = await newRun()
  const other = await createRun(db.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['c.png'] }, 600)
  const mine = '11111111-1111-5111-8111-111111111111'
  const foreign = '22222222-2222-5222-8222-222222222222'
  await db.pool.query("UPDATE steps SET status = 'submitted', provider_job_id = $2 WHERE run_id = $1 AND seq = 2", [run.id, mine])
  await db.pool.query("UPDATE steps SET status = 'submitted', provider_job_id = $2 WHERE run_id = $1 AND seq = 1", [other.id, foreign])
  const last = (await idsInDb(run.id)).at(-1)!
  const url = `${base}/api/runs/${run.id}/events`

  const s = await listen(`${url}?afterId=${last}`)
  await sleep(50) // поток открылся и подписался
  hub.push({ t: 'progress', id: foreign, v: 9, m: 10 }) // задача другого прогона
  hub.push({ t: 'progress', id: mine, v: 3, m: 10 })
  await until('процент дошёл', () => s.blocks.length === 1)
  await addEvent(db.pool, run.id, 'run.claimed', {})
  await until('и обычное событие', () => s.blocks.length === 2)
  await s.drop()

  const [p, e] = s.blocks
  assert.equal(p!.event, 'step.progress')
  assert.equal(p!.id, null, 'у процента нет номера: Last-Event-ID он не двигает')
  assert.deepEqual(p!.data.payload, { seq: 2, progress: 30 })
  assert.equal(p!.data.runId, run.id)
  assert.equal(e!.event, 'run.claimed')
  // В базе процента нет, и после переподключения он не приходит заново.
  assert.equal((await db.pool.query("SELECT count(*)::int AS n FROM events WHERE type = 'step.progress'")).rows[0].n, 0)
  const again = await listen(`${url}?afterId=0`, { 'Last-Event-ID': String(last) })
  await until('догнал', () => again.blocks.length === 1)
  await sleep(50)
  await again.drop()
  assert.deepEqual(again.blocks.map((b) => b.event), ['run.claimed'])
})
