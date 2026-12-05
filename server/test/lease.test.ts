// Шаг 1: очередь и аренда. Каждый тест отвечает на один вопрос из «Ответь себе» (docs/steps/01-queue-and-lease.md).
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type pg from 'pg'
import { claim, finish, heartbeat, release, type Lease } from '../src/lease.ts'
import { createRun, getRun, itemOf, stepCount, type RunInput } from '../src/runs.ts'
import { runOne } from '../src/worker.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'
import type { Pipeline } from '../../shared/types.ts'

let db: TestDb | null = null
let upscale: Pipeline
before(async () => {
  db = await testDb()
  upscale = (await loadPipelines(repoPipelines)).items.get('upscale')!.pipeline
})
after(async () => { await db?.drop() })

const newRun = (items: string[] = ['a.png']) => createRun(db!.pool, upscale, { pipelineId: 'upscale', params: {}, items }, 600)
const count = async (pool: pg.Pool, sql: string, args: unknown[] = []) => Number((await pool.query(sql, args)).rows[0].n)

test('номер шага → файл и вариант: файл за файлом, внутри — все варианты', () => {
  const input: RunInput = { pipeline: 'upscale', params: {}, items: ['a', 'b'], vary: { param: 'model', values: ['x', 'y', 'z'] }, save: null }
  assert.equal(stepCount(input), 6)
  assert.deepEqual([1, 2, 3, 4, 6].map((s) => itemOf(input, s)), [
    { item: 'a', variant: 'x' }, { item: 'a', variant: 'y' }, { item: 'a', variant: 'z' }, { item: 'b', variant: 'x' }, { item: 'b', variant: 'z' },
  ])
  assert.equal(stepCount({ ...input, items: [], vary: null }), 1)
})

test('прогон и все его шаги создаются вместе; ключ шага — <run>:<seq>', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await createRun(db.pool, upscale, { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'], vary: { param: 'model', values: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] } }, 600)
  assert.equal(run.status, 'queued')
  assert.equal(run.steps, 4)
  assert.ok(run.position! >= 1)
  const detail = (await getRun(db.pool, run.id))!
  assert.deepEqual(detail.steps.map((s) => s.idempotencyKey), [1, 2, 3, 4].map((n) => `${run.id}:${n}`))
  assert.deepEqual(detail.steps[2]!.item, 'b.png')
  assert.deepEqual(detail.events.map((e) => e.type), ['run.queued'])
})

test('вопрос 1: два воркера, сто прогонов — каждый взят ровно один раз', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const ids = new Set<string>()
  for (let i = 0; i < 100; i++) ids.add((await newRun()).id)
  // Два воркера гоняют claim одновременно, каждый со своими соединениями — как два процесса.
  const worker = async (name: string) => {
    const mine: string[] = []
    for (;;) {
      const lease = await claim(db!.pool, name, 30)
      if (!lease) return mine
      if (!ids.has(lease.runId)) continue // прогоны из других тестов файла не считаем
      mine.push(lease.runId)
      assert.equal(await finish(db!.pool, lease, { status: 'succeeded' }), true)
    }
  }
  const [a, b] = await Promise.all([worker('w1'), worker('w2')])
  const all = [...a, ...b]
  assert.equal(new Set(all).size, all.length, 'ни один прогон не взят дважды')
  assert.equal(all.length, 100)
  assert.ok(a.length > 0 && b.length > 0, `работали оба: ${a.length} и ${b.length}`)
  assert.equal(await count(db.pool, "SELECT count(*) n FROM events WHERE type = 'run.claimed' AND run_id = ANY($1)", [[...ids]]), 100)
})

test('вопрос 3: опоздавший воркер ничего не пишет в прогон, который ведёт другой', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  const a = (await claim(db.pool, 'old', 30))!
  assert.equal(a.runId, run.id)
  // «old» завис: его аренда истекла. Не ждём 30 секунд — переводим часы аренды назад.
  await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
  const b = (await claim(db.pool, 'new', 30))!
  assert.equal(b.runId, run.id)
  assert.equal(b.attempt, a.attempt + 1)
  // «old» проснулся и пытается продлить и закончить — оба раза мимо.
  assert.equal(await heartbeat(db.pool, a, 30), false)
  assert.equal(await finish(db.pool, a, { status: 'succeeded' }), false)
  assert.equal((await getRun(db.pool, run.id))!.run.status, 'running', 'прогон всё ещё у нового воркера')
  assert.equal(await finish(db.pool, b, { status: 'succeeded' }), true)
  const types = (await getRun(db.pool, run.id))!.events.map((e) => e.type)
  assert.deepEqual(types, ['run.queued', 'run.claimed', 'run.reclaimed', 'run.succeeded'])
})

test('runOne: аренду забрали посреди работы — воркер бросает прогон и не завершает его', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  const lease = (await claim(db.pool, 'slow', 1))!
  assert.equal(lease.runId, run.id)
  const outcome = await runOne(db.pool, lease, {
    owner: 'slow', leaseSeconds: 1, idleMs: 0,
    work: async () => {
      // Пока «slow» работает, аренду у него забирают.
      await db!.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
      await claim(db!.pool, 'thief', 30)
      await new Promise((r) => setTimeout(r, 600)) // пульс успевает узнать, что аренды нет
    },
  })
  assert.equal(outcome, 'lost')
  assert.equal((await getRun(db.pool, run.id))!.run.status, 'running')
})

test('вопрос 2: воркер убит kill -9 посреди работы — прогон подбирает другой после конца аренды', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun()
  // Настоящий процесс воркера: аренда 2 с, «работа» 30 с — убьём его посреди.
  const child = spawn(process.execPath, [new URL('../src/worker-main.ts', import.meta.url).pathname], {
    env: { ...process.env, DATABASE_URL: db.url, LEASE_SECONDS: '2', WORK_MS: '30000', WORKER_NAME: 'doomed', EXCLUSIVE: '0' },
    stdio: 'ignore',
  })
  try {
    // Ждём, пока он возьмёт прогон.
    for (let i = 0; i < 100; i++) {
      const owner = (await db.pool.query('SELECT lease_owner FROM runs WHERE id = $1', [run.id])).rows[0].lease_owner
      if (owner === 'doomed') break
      await new Promise((r) => setTimeout(r, 100))
    }
    child.kill('SIGKILL')
    const killedAt = Date.now()
    // Сразу взять нельзя: аренда ещё жива.
    assert.equal((await claim(db.pool, 'rescuer', 30))?.runId === run.id, false)
    // Через 2 секунды аренды без пульса — можно.
    let rescued = null
    while (!rescued && Date.now() - killedAt < 6000) {
      const l = await claim(db.pool, 'rescuer', 30)
      if (l?.runId === run.id) rescued = l
      else await new Promise((r) => setTimeout(r, 200))
    }
    assert.ok(rescued, 'прогон подобран')
    assert.ok(Date.now() - killedAt >= 1500, 'не раньше, чем кончилась аренда')
    assert.equal(rescued.attempt, 2)
    assert.equal(await finish(db.pool, rescued, { status: 'succeeded' }), true)
    const types = (await getRun(db.pool, run.id))!.events.map((e) => e.type)
    assert.deepEqual(types, ['run.queued', 'run.claimed', 'run.reclaimed', 'run.succeeded'])
  } finally {
    child.kill('SIGKILL')
  }
})

test('API: POST /runs создаёт прогон, GET /runs и /runs/:id его показывают', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { buildApp } = await import('../src/app.ts')
  const { loadConfig } = await import('../src/config.ts')
  // Своя папка данных с загруженными x.png и y.png: прогон создаётся только из них (05.12), а data/ владельца тест не трогает.
  const { mkdir, mkdtemp, writeFile } = await import('node:fs/promises')
  const { join } = await import('node:path')
  const { tmpdir } = await import('node:os')
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-lease-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['x.png', 'y.png']) await writeFile(join(dataDir, 'uploads', f), 'x')
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: '/нет' })
  const app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: db.pool })
  const created = await app.inject({ method: 'POST', url: '/api/runs', payload: { pipelineId: 'upscale', params: {}, items: ['x.png', 'y.png'] } })
  assert.equal(created.statusCode, 201)
  const run = created.json()
  assert.equal(run.steps, 2)
  assert.ok((await app.inject({ url: '/api/runs' })).json().some((r: { id: string }) => r.id === run.id))
  assert.equal((await app.inject({ url: `/api/runs/${run.id}` })).json().steps.length, 2)
  assert.equal((await app.inject({ url: '/api/runs/00000000-0000-0000-0000-000000000000' })).statusCode, 404)
  assert.equal((await app.inject({ method: 'POST', url: '/api/runs', payload: { pipelineId: 'нет-такого' } })).statusCode, 404)
})

// Шаг 6б, находка 3 (05.12): «попытка 12» у прогона, у которого воркер ни разу не падал. `attempt` считает захваты и остаётся
// ограждающим номером; человеку нужно другое — сколько раз прогон подобрали после падения воркера (`reclaims`).
test('reclaims считает только подборы после падения, а attempt — все захваты', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await db.pool.query("UPDATE runs SET status = 'cancelled', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')") // claim берёт самый старый: чужие прогоны прежних тестов не мешают
  const run = await newRun()
  assert.equal(run.reclaims, 0)
  for (let i = 0; i < 3; i++) { // три раза «ComfyUI не отвечает»: воркер жив, прогон возвращается в очередь
    const got: Lease = (await claim(db.pool, "w1", 60))!
    assert.equal(await release(db.pool, got, 'ComfyUI не отвечает'), true)
  }
  const fourth = (await claim(db.pool, 'w1', 60))!
  assert.equal(fourth.attempt, 4, 'захватов четыре: ограждающий номер растёт, как и раньше')
  assert.equal((await getRun(db.pool, run.id))!.run.reclaims, 0, 'а воркер не падал ни разу')
  await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id]) // воркер умер
  const fifth = (await claim(db.pool, 'w2', 60))!
  assert.equal(fifth.attempt, 5)
  const after = (await getRun(db.pool, run.id))!.run
  assert.equal(after.reclaims, 1)
  assert.equal(after.attempt, 5)
})
