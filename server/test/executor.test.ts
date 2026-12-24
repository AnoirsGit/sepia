// Шаг 3: строка executors, воркер, который её слушается, маршруты и снимок очереди. Нужен настоящий PostgreSQL.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from '../src/db.ts'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { claim } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { runOne, workerLoop } from '../src/worker.ts'
import { LiveHub, listenProgress } from '../src/live.ts'
import { progressNotifier } from '../src/gate-io.ts'
import { RunPaused, clockOf, clearExpiredHold, gateHold, gateReadiness, publish, readControl, readRow, setDesired, setHold, viewOf, type Publish } from '../src/executor.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const NAME = 'pc'
const STALE = 15_000

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-gate-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png']) await writeFile(join(dataDir, 'uploads', f), PNG)
})
after(async () => { await db?.drop() })

const ok = (state: Publish['state'] = 'ready', reason = 'работает', queue: Publish['queue'] = []): Publish => ({ state, reason, since: Date.now(), owned: true, vramUsedMb: 9000, vramTotalMb: 16000, queue })
async function resetRow() {
  await db!.pool.query('DELETE FROM executors')
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
}
const upscale = () => catalog.items.get('upscale')!.pipeline
const newRun = (items = ['a.png']) => createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items }, 600)
const cfg = (extra: Record<string, string> = {}) => loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', EXECUTOR_NAME: NAME, ...extra })

test('миграция повторяема: ещё один прогон схемы ничего не ломает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await migrate(db.pool)
  await migrate(db.pool)
})

test('пульс gate не затирает желания владельца: desired и hold_until остаются', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  const until = new Date(Date.now() + 3600_000)
  await setHold(db.pool, NAME, until) // кнопка нажата до того, как gate вообще писал строку
  await publish(db.pool, NAME, ok())
  await publish(db.pool, NAME, ok('held', 'пауза'))
  const c = await readControl(db.pool, NAME)
  assert.equal(c.desired, 'hold')
  assert.equal(c.holdUntilMs, until.getTime())
})

test('вид: свежий пульс — как в строке; нет строки или пульс старый — offline с честной причиной', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  assert.equal(viewOf(await readRow(db.pool, NAME), NAME, Date.now(), STALE).state, 'offline')
  assert.match(viewOf(null, NAME, Date.now(), STALE).reason, /ни разу не запускался/)
  await publish(db.pool, NAME, ok('sleeping', 'подниму, когда будет работа'))
  const row = await readRow(db.pool, NAME)
  assert.equal(viewOf(row, NAME, Date.now(), STALE).state, 'sleeping')
  const old = viewOf(row, NAME, Date.now() + 60_000, STALE)
  assert.equal(old.state, 'offline')
  assert.match(old.reason, /молчит/)
  assert.equal(old.gate, 'absent')
})

test('пауза, у которой вышло время, читателю уже не пауза — даже если gate ещё не снял её', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  await publish(db.pool, NAME, ok('held', 'пауза'))
  await db.pool.query("UPDATE executors SET desired = 'hold', hold_until = now() - interval '1 minute' WHERE name = $1", [NAME])
  const v = viewOf(await readRow(db.pool, NAME), NAME, Date.now(), STALE)
  assert.equal(v.state, 'sleeping')
  assert.equal(v.holdUntil, null)
  assert.equal(v.desired, 'auto')
  await clearExpiredHold(db.pool, NAME)
  assert.equal((await readControl(db.pool, NAME)).desired, 'auto')
  // а будущая пауза не снимается
  await setHold(db.pool, NAME, new Date(Date.now() + 3600_000))
  await clearExpiredHold(db.pool, NAME)
  assert.equal((await readControl(db.pool, NAME)).desired, 'hold')
})

test('воркер: пока gate жив, берёт прогон при ready и external, не берёт при паузе, запуске и ошибке; причина — у прогона', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  await publish(db.pool, NAME, ok('starting', 'запускается…')) // gate уже жив, когда воркер встаёт
  const run = await newRun()
  const claimed: string[] = []
  const stop = new AbortController()
  let direct = false // прямая проверка ComfyUI: gate жив — её быть не должно
  const loop = workerLoop(db.pool, {
    owner: 'w', leaseSeconds: 30, idleMs: 20, exclusive: true, stop: stop.signal, log: () => {},
    ready: () => gateReadiness(db!.pool, NAME, STALE, async () => { direct = true; return false }),
    work: async (lease) => { claimed.push(lease.runId) },
  })
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
  const reason = async () => (await getRun(db!.pool, run.id))!.run.reason
  // Воркер при простое растягивает паузу между проверками (до 15 с), поэтому ждём результат опросом, а не часами.
  const until1 = async (want: (r: string | null) => boolean) => { for (let i = 0; i < 100 && !want(await reason()); i++) await wait(50) }
  try {
    await publish(db.pool, NAME, ok('starting', 'запускается…'))
    await until1((r) => r === 'жду ComfyUI: запускается…')
    assert.deepEqual(claimed, [])
    assert.equal(await reason(), 'жду ComfyUI: запускается…')
    await publish(db.pool, NAME, ok('failed', 'ComfyUI не запускается: start-limit-hit'))
    await until1((r) => /start-limit-hit/.test(r ?? ''))
    assert.match((await reason())!, /не запускается: start-limit-hit/, 'новая причина заменяет прежнюю')
    const until = Date.now() + 3600_000
    await setHold(db.pool, NAME, new Date(until))
    await publish(db.pool, NAME, ok('held', 'пауза'))
    await until1((r) => /^пауза до/.test(r ?? ''))
    assert.deepEqual(claimed, [], 'пауза — новые прогоны не берутся')
    assert.equal(await reason(), `пауза до ${clockOf(until)}`)
    assert.equal(direct, false, 'gate жив — воркер ComfyUI сам не опрашивает')
    // прогоны при паузе принимаются и ждут: очередь не блокируется
    assert.equal((await newRun()).status, 'queued')
    await setHold(db.pool, NAME, null)
    await publish(db.pool, NAME, ok('external', 'запущен не нами'))
    for (let i = 0; i < 400 && claimed.length === 0; i++) await wait(50)
    assert.equal(claimed[0], run.id, 'external — ComfyUI чужой, но используем')
    assert.match(JSON.stringify((await getRun(db.pool, run.id))!.events.map((e) => e.type)), /comfy_back/, 'причина снята')
  } finally {
    stop.abort(); await loop
  }
})

test('воркер: gate молчит — прежняя прямая проверка ComfyUI; пауза «играю до» действует и без gate', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  await publish(db.pool, NAME, ok('held', 'пауза'))
  await setHold(db.pool, NAME, new Date(Date.now() + 3600_000))
  await db.pool.query("UPDATE executors SET heartbeat = now() - interval '5 minutes'")
  let asked = 0
  // Шаг 9в: пауза — одно правило для графа и команды, и до взятия, и на границе шагов; ComfyUI в паузу не спрашивают.
  assert.match((await gateReadiness(db.pool, NAME, STALE, async () => { asked++; return true })).reason, /^пауза до /)
  assert.equal((await gateReadiness(db.pool, NAME, STALE, async () => { asked++; return true })).ok, false)
  assert.equal(asked, 0)
  assert.match((await gateHold(db.pool, NAME, STALE))!, /^пауза до /, '«играю до …» — слово самого сервера: молчащий gate его не отменяет')
  await setHold(db.pool, NAME, null)
  assert.deepEqual(await gateReadiness(db.pool, NAME, STALE, async () => { asked++; return false }), { ok: false, reason: 'не отвечает' })
  assert.deepEqual(await gateReadiness(db.pool, NAME, STALE, async () => { asked++; return true }), { ok: true, reason: 'не отвечает' })
  assert.equal(asked, 2)
  assert.deepEqual(await gateReadiness({ query: async () => { throw new Error('база') } } as never, NAME, STALE, async () => true), { ok: true, reason: 'не отвечает' }, 'база не ответила — как без gate')
})

/** ComfyUI, который сразу «считает» любой граф и отдаёт PNG: чтобы шаги проходили, а пауза проверялась между ними. */
async function instantComfy() {
  const prompts: string[] = []
  const history = new Map<string, any>()
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const url = new URL(req.url!, 'http://x')
    const json = (v: unknown, code = 200) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (url.pathname === '/upload/image') return json({ name: 'x.png', subfolder: 'sepia', type: 'input' })
    if (url.pathname === '/prompt') {
      const p = JSON.parse(Buffer.concat(chunks).toString())
      prompts.push(p.prompt_id)
      const [saveId, save] = Object.entries<any>(p.prompt).find(([, x]) => x.class_type === 'SaveImage')!
      const prefix: string = save.inputs.filename_prefix
      history.set(p.prompt_id, { status: { status_str: 'success', completed: true, messages: [] }, outputs: { [saveId]: { images: [{ filename: `${prefix.slice(prefix.lastIndexOf('/') + 1)}_00001_.png`, subfolder: prefix.slice(0, prefix.lastIndexOf('/')), type: 'output' }] } } })
      return json({ prompt_id: p.prompt_id })
    }
    if (url.pathname.startsWith('/history/')) { const id = url.pathname.slice(9); return json(history.has(id) ? { [id]: history.get(id) } : {}) }
    if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
    json({}, 404)
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, prompts, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('«Играю» посреди прогона: текущий шаг доделан, второй не начат, прогон отпущен с причиной «пауза до …»', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  const comfy = await instantComfy()
  try {
    const run = await newRun(['a.png', 'b.png'])
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    const until = Date.now() + 3600_000
    const waiting = (e: unknown) => (e instanceof ComfyUnreachable || e instanceof RunPaused ? e.message : null)
    // Пауза «наступает» ровно после первого отправленного шага — как если бы владелец нажал кнопку во время него.
    const pause = async () => (comfy.prompts.length >= 1 ? `пауза до ${clockOf(until)}` : null)
    const d = { pool: db.pool, config: cfg(), catalog, comfy: new ComfyClient(comfy.url, 10), pause }
    const outcome = await runOne(db.pool, lease, { owner: 'w', leaseSeconds: 30, idleMs: 10, waiting, work: (l, alive) => executeRun(d, l, alive) })
    assert.equal(outcome, 'waiting')
    assert.equal(comfy.prompts.length, 1, 'второй шаг в ComfyUI не ушёл')
    const got = (await getRun(db.pool, run.id))!
    assert.equal(got.run.status, 'queued')
    assert.deepEqual(got.steps.map((s) => s.status), ['succeeded', 'pending'])
    assert.equal(got.run.reason, `пауза до ${clockOf(until)}`)
    // Пауза кончилась — прогон продолжается с второго шага, первый заново не считается.
    const again = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun({ ...d, pause: async () => null }, again, () => true)
    assert.equal(comfy.prompts.length, 2)
  } finally {
    await comfy.close()
  }
})

test('маршруты: /executor, desired, hold с проверками, снятие паузы', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  const app = buildApp({ config: cfg(), catalog, pool: db.pool })
  assert.equal((await app.inject({ url: '/executor' })).json().state, 'offline', 'gate не запускался')
  await publish(db.pool, NAME, ok('sleeping', 'подниму, когда будет работа'))
  let ex = (await app.inject({ url: '/api/executor' })).json()
  assert.equal(ex.state, 'sleeping')
  assert.equal(ex.name, NAME)
  assert.equal('queue' in ex, false, 'снимок очереди — отдельным адресом, не в строке состояния')

  assert.equal((await app.inject({ method: 'POST', url: '/executor/desired', payload: { desired: 'hold' } })).statusCode, 400)
  ex = (await app.inject({ method: 'POST', url: '/executor/desired', payload: { desired: 'up' } })).json()
  assert.equal(ex.desired, 'up')

  const bad = (payload: unknown) => app.inject({ method: 'POST', url: '/executor/hold', payload: payload as object })
  assert.equal((await bad({})).statusCode, 400)
  assert.equal((await bad({ until: 'завтра' })).statusCode, 400)
  assert.equal((await bad({ until: new Date(Date.now() - 1000).toISOString() })).statusCode, 400, 'прошедшее время — отказ')
  assert.equal((await bad({ until: new Date(Date.now() + 30 * 86400_000).toISOString() })).statusCode, 400, 'больше недели — отказ')
  const until = new Date(Date.now() + 3 * 3600_000).toISOString()
  ex = (await bad({ until })).json()
  assert.equal(ex.desired, 'hold')
  assert.equal(ex.holdUntil, until)
  await publish(db.pool, NAME, ok('held', 'пауза'))
  assert.equal((await app.inject({ url: '/executor' })).json().state, 'held')
  ex = (await bad({ until: null })).json()
  assert.equal(ex.desired, 'auto')
  assert.equal(ex.holdUntil, null)
  // «Запустить» во время паузы её не снимает: 409, пауза и desired на месте; снимает только hold {until: null}
  await bad({ until })
  const refused = await app.inject({ method: 'POST', url: '/executor/desired', payload: { desired: 'up' } })
  assert.equal(refused.statusCode, 409)
  assert.match(refused.json().message, /^пауза до \d\d:\d\d — сначала сними паузу$/)
  ex = (await app.inject({ url: '/executor' })).json()
  assert.equal(ex.desired, 'hold')
  assert.equal(ex.holdUntil, until)
  await bad({ until: null })
  ex = (await app.inject({ method: 'POST', url: '/executor/desired', payload: { desired: 'up' } })).json()
  assert.equal(ex.desired, 'up')
  assert.equal(ex.holdUntil, null)

  const noDb = buildApp({ config: cfg(), catalog, pool: null })
  assert.equal((await noDb.inject({ url: '/executor' })).json().state, 'offline')
  assert.equal((await noDb.inject({ method: 'POST', url: '/executor/desired', payload: { desired: 'up' } })).statusCode, 503)
})

test('/comfy/queue: наши задачи помечены sepia, остальные — чужая; проценты только у нашей идущей', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  const hub = new LiveHub()
  const app = buildApp({ config: cfg(), catalog, pool: db.pool, live: hub })
  const run = await newRun()
  const mine = '11111111-1111-4111-8111-111111111111'
  const queue: Publish['queue'] = [
    { id: mine, status: 'running', source: 'sepia', createdAt: null, runId: run.id, seq: 1 },
    { id: 'foreign-run', status: 'running', source: 'чужая', createdAt: null },
    { id: 'f2', status: 'pending', source: 'чужая', createdAt: null },
  ]
  await publish(db.pool, NAME, ok('ready', 'работает', queue))
  hub.push({ t: 'progress', id: mine, v: 5, m: 20 })
  hub.push({ t: 'progress', id: 'foreign-run', v: 9, m: 10 }) // даже если процент каким-то путём пришёл — чужой не показываем
  const q = (await app.inject({ url: '/comfy/queue' })).json()
  assert.equal(q.state, 'ready')
  assert.deepEqual(q.running.map((j: any) => [j.source, j.progress?.percent ?? null]), [['sepia', 25], ['чужая', null]])
  assert.equal(q.running[0].runId, run.id)
  assert.deepEqual(q.pending.map((j: any) => j.source), ['чужая'])
  await db.pool.query("UPDATE executors SET heartbeat = now() - interval '5 minutes'")
  const stale = (await app.inject({ url: '/comfy/queue' })).json()
  assert.equal(stale.state, 'offline')
  assert.deepEqual([stale.running, stale.pending], [[], []], 'gate молчит — старый снимок за правду не выдаём')
})

test('gate: снимок из ourJobs находит шаги по provider_job_id', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await resetRow()
  const run = await newRun()
  await db.pool.query("UPDATE steps SET provider_job_id = 'abc-123' WHERE run_id = $1 AND seq = 1", [run.id])
  const { ourJobs } = await import('../src/executor.ts')
  const m = await ourJobs(db.pool, ['abc-123', 'zzz'])
  assert.deepEqual([...m.entries()], [['abc-123', { runId: run.id, seq: 1 }]])
  assert.equal((await ourJobs(db.pool, [])).size, 0)
})

test('поток процентов: gate → NOTIFY → сервер слушает → SSE /comfy/live отдаёт; конец задачи сбрасывает процент', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const hub = new LiveHub()
  const sub = listenProgress(db.url, hub, () => {})
  const app = buildApp({ config: cfg({ SEPIA_ALLOWED_HOSTS: '127.0.0.1' }), catalog, pool: db.pool, live: hub })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const port = (app.server.address() as { port: number }).port
  const ctl = new AbortController()
  try {
    const res = await fetch(`http://127.0.0.1:${port}/comfy/live`, { signal: ctl.signal })
    assert.equal(res.headers.get('content-type'), 'text/event-stream')
    const reader = res.body!.getReader()
    await new Promise((r) => setTimeout(r, 300)) // LISTEN успел подняться
    const notify = progressNotifier(db.pool, () => {})
    notify({ t: 'progress', id: 'job-1', v: 3, m: 12 })
    let text = ''
    const dec = new TextDecoder()
    for (let i = 0; i < 20 && !text.includes('event: progress'); i++) text += dec.decode((await reader.read()).value)
    assert.match(text, /event: progress\ndata: \{"id":"job-1","value":3,"max":12,"percent":25\}/)
    assert.equal(hub.progressOf('job-1')!.percent, 25)
    notify({ t: 'done', id: 'job-1', ok: true })
    for (let i = 0; i < 20 && !text.includes('event: done'); i++) text += dec.decode((await reader.read()).value)
    assert.match(text, /event: done/)
    assert.equal(hub.progressOf('job-1'), null)
  } finally {
    ctl.abort()
    await sub.close()
    await app.close()
  }
})
