// Шаг 1в: «нет связи ≠ провал». Подставной ComfyUI, который умеет пропасть посреди шага.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish, release } from '../src/lease.ts'
import { createRun, getRun, listRuns } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient, ComfyUnreachable, comfyReady } from '../src/providers/comfy.ts'
import { runOne, workerLoop } from '../src/worker.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** ComfyUI, у которого можно «выдернуть шнур»: `drop` — рвёт соединение на /prompt, `fail` — отдаёт ошибку исполнения. */
async function flakyComfy(mode: { drop?: boolean; fail?: boolean } = {}) {
  const prompts: unknown[] = []
  let port = 0
  const make = () => createServer(async (req, res) => {
    for await (const _ of req) { /* тело нам не нужно */ }
    const url = new URL(req.url!, 'http://x')
    const json = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (url.pathname === '/system_stats') return json({ devices: [] })
    if (url.pathname === '/upload/image') return json({ name: 'x.png', subfolder: 'sepia', type: 'input' })
    if (url.pathname === '/prompt') {
      if (mode.drop) return req.socket.destroy() // соединение оборвалось посреди шага
      prompts.push(1)
      return json({ prompt_id: 'p1' })
    }
    if (url.pathname.startsWith('/history/')) {
      return json({ p1: { status: { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'нет памяти карты' }]] } } })
    }
    res.writeHead(404); res.end('{}')
  })
  let server: Server = make()
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  port = (server.address() as { port: number }).port
  return {
    url: `http://127.0.0.1:${port}`,
    prompts,
    close: () => new Promise<void>((r) => server.close(() => r())),
    /** Поднять на том же порту (после close): «ComfyUI запустили». */
    reopen: async () => { server = make(); await new Promise<void>((r) => server.listen(port, '127.0.0.1', r)) },
  }
}

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-wait-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

const upscale = () => catalog.items.get('upscale')!.pipeline
const newRun = () => createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
const deps = (url: string) => ({ pool: db!.pool, config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: url }), catalog, comfy: new ComfyClient(url, 10) })
const waiting = (e: unknown) => (e instanceof ComfyUnreachable ? e.message : null)
async function clearLive() {
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
}
const eventTypes = async (id: string) => (await getRun(db!.pool, id))!.events.map((e) => e.type)

test('ComfyUI не отвечает — воркер прогон не берёт, пишет причину один раз и берёт, когда карта вернулась', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await flakyComfy()
  const url = comfy.url
  await comfy.close() // карта «выключена»
  const run = await newRun()
  const logs: string[] = []
  const claimed: string[] = []
  const stop = new AbortController()
  const loop = workerLoop(db.pool, {
    owner: 'w', leaseSeconds: 30, idleMs: 20, exclusive: true, stop: stop.signal,
    log: (m) => logs.push(m), ready: () => comfyReady(url, 200), waiting,
    work: async (lease) => { claimed.push(lease.runId) },
  })
  try {
    await new Promise((r) => setTimeout(r, 400)) // за это время было много тиков
    assert.deepEqual(claimed, [], 'пока карты нет — не брал')
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.run.status, 'queued')
    assert.equal(d.run.attempt, 0, 'не брал — попытка не тронута')
    assert.equal(d.events.filter((e) => e.type === 'run.waiting_comfy').length, 1, 'причина записана один раз, не на каждый тик')
    assert.equal(logs.filter((l) => l.includes('не отвечает')).length, 1, 'в лог — одна строка на смену состояния')
    assert.match(d.run.reason!, /^жду ComfyUI: не отвечает с \d\d:\d\d$/)
    assert.match((await listRuns(db.pool)).find((r) => r.id === run.id)!.reason!, /жду ComfyUI/)

    await comfy.reopen() // карту включили
    for (let i = 0; i < 100 && claimed.length === 0; i++) await new Promise((r) => setTimeout(r, 50))
    assert.deepEqual(claimed, [run.id])
    assert.equal(logs.filter((l) => l.includes('снова отвечает')).length, 1)
  } finally {
    stop.abort()
    await loop
    await comfy.close().catch(() => {})
  }
})

test('связь оборвалась посреди шага — прогон назад в queued, не failed, событие в той же записи', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await flakyComfy({ drop: true })
  try {
    const run = await newRun()
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    assert.equal(lease.attempt, 1)
    const logs: string[] = []
    const outcome = await runOne(db.pool, lease, { owner: 'w', leaseSeconds: 30, idleMs: 10, waiting, log: (m) => logs.push(m), work: (l, alive) => executeRun(deps(comfy.url), l, alive) })
    assert.equal(outcome, 'waiting')
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.run.status, 'queued')
    assert.equal(d.run.error, null)
    assert.equal(d.run.attempt, 1, 'отпускание попытку не тратит и не откатывает (номер — ограждающий)')
    assert.notEqual(d.steps[0]!.status, 'failed')
    assert.ok(d.events.some((e) => e.type === 'run.waiting_comfy'))
    assert.ok(!d.events.some((e) => e.type === 'run.failed' || e.type === 'step.failed'))
    const raw = await db.pool.query('SELECT lease_owner, lease_until FROM runs WHERE id = $1', [run.id])
    assert.deepEqual(raw.rows[0], { lease_owner: null, lease_until: null })
    assert.match(d.run.reason!, /жду ComfyUI/)
    // Следующее взятие — как обычно, с новым номером.
    assert.equal((await claim(db.pool, 'w2', 30, { exclusive: true }))!.attempt, 2)
  } finally {
    await comfy.close()
  }
})

test('фенсинг: опоздавший release ничего не меняет и не пишет событие', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await newRun()
  const old = (await claim(db.pool, 'old', 30, { exclusive: true }))!
  await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
  const fresh = (await claim(db.pool, 'fresh', 30, { exclusive: true }))!
  assert.equal(fresh.attempt, 2)
  assert.equal(await release(db.pool, old, 'не отвечает'), false)
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.run.status, 'running')
  assert.ok(!d.events.some((e) => e.type === 'run.waiting_comfy'))
  assert.equal(await release(db.pool, fresh, 'не отвечает'), true)
  assert.equal(await release(db.pool, fresh, 'не отвечает'), false, 'второй раз — уже не running')
  await finish(db.pool, fresh, { status: 'failed' }).catch(() => {})
})

test('ошибка исполнения от самого ComfyUI — по-прежнему провал, не ожидание', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await flakyComfy({ fail: true })
  try {
    const run = await newRun()
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    const outcome = await runOne(db.pool, lease, { owner: 'w', leaseSeconds: 30, idleMs: 10, waiting, work: (l, alive) => executeRun(deps(comfy.url), l, alive) })
    assert.equal(outcome, 'done')
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.run.status, 'failed')
    assert.equal(d.steps[0]!.status, 'failed')
    assert.deepEqual((await eventTypes(run.id)).filter((x) => x === 'run.waiting_comfy'), [])
  } finally {
    await comfy.close()
  }
})
