// Шаг 6: сбои (docs/steps/06-failures.md). Закрытый список причин — один в коде и в базе; два регрессионных теста на
// сбои, которые уже случались на карте (02.12 и 03.12, см. docs/notes.md); журнал считает числа урока 06.
// Регрессия проверяет итог, а не путь: статус и причину шага, сколько задач ушло в ComfyUI, сколько списано.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient, ComfyError, ComfyInterrupted } from '../src/providers/comfy.ts'
import { failureOf, StepFailure } from '../src/failures.ts'
import { journal } from '../src/journal.ts'
import { buildApp } from '../src/app.ts'
import { FAILURES } from '../../shared/types.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-fail-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

const deps = (comfyUrl: string, env: Record<string, string> = {}) => ({
  pool: db!.pool, catalog, comfy: new ComfyClient(comfyUrl, 10),
  config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl, ...env }),
})
const upscale = () => catalog.items.get('upscale')!.pipeline
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const oneRun = () => createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!

test('закрытый список один: тот же в коде и в ограничении базы; слово не из списка и упавший шаг без причины база не примет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const def = (await db.pool.query<{ d: string }>("SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = 'steps_failure_check'")).rows[0]!.d
  assert.deepEqual([...def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort(), [...FAILURES].sort())
  await clearLive()
  const run = await oneRun()
  await assert.rejects(db.pool.query("UPDATE steps SET status = 'failed', failure = 'сеть', error = 'x' WHERE run_id = $1", [run.id]), /steps_failure_check/)
  await assert.rejects(db.pool.query("UPDATE steps SET status = 'failed', error = 'x' WHERE run_id = $1", [run.id]), /steps_failure_needed/, 'у каждого упавшего шага — причина')
  await assert.rejects(db.pool.query("UPDATE steps SET status = 'succeeded', failure = 'internal' WHERE run_id = $1", [run.id]), /steps_failure_needed/, 'у готового причины нет')
})

test('причина по ошибке: у каждого пути сбоя своё слово, незнакомая ошибка — internal, секунды карты берутся из ошибки', () => {
  assert.deepEqual(failureOf(new ComfyError('файл больше', 'input_too_large')), { failure: 'input_too_large', message: 'файл больше', gpuSeconds: 0 })
  assert.deepEqual(failureOf(new ComfyInterrupted(4.2)), { failure: 'interrupted', message: 'задачу прервали в ComfyUI до конца расчёта', gpuSeconds: 4.2 })
  assert.equal(failureOf(new StepFailure('input_changed', 'файл пропал')).failure, 'input_changed')
  assert.equal(failureOf(new ComfyError('скачать x: ответ 500')).failure, 'provider_error', 'служебный вызов ComfyUI ответил не так')
  assert.deepEqual(failureOf(new TypeError('x is undefined')), { failure: 'internal', message: 'x is undefined', gpuSeconds: 0 })
  assert.equal(failureOf('строка').failure, 'internal')
})

test('регрессия 02.12 (три прогона видео): ComfyUI не принял файл по размеру — шаг failed «input_too_large», на карту ничего не ушло, списано 0', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.uploadLimit = 10 // как --max-upload-size: файл больше — 413
  try {
    const run = await oneRun()
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'failed')
    assert.equal(d.steps[0]!.failure, 'input_too_large')
    assert.match(d.steps[0]!.error!, /COMFY_INPUT_DIR/, 'в причине сказано, что делать')
    assert.equal(comfy.prompts.length, 0, 'граф в ComfyUI не отправлен')
    assert.equal(d.run.spentCredits, 0)
    // Починка, которая уже есть: ComfyUI на этом же ПК — файл ложится в его input ссылкой, загрузки нет вовсе.
    const inputDir = await mkdtemp(join(tmpdir(), 'sepia-comfy-input-'))
    const again = await oneRun()
    const lease2 = await take()
    await executeRun(deps(comfy.url, { COMFY_INPUT_DIR: inputDir }), lease2, () => true)
    assert.equal((await getRun(db.pool, again.id))!.steps[0]!.status, 'succeeded')
    assert.equal(comfy.uploads.length, 0, 'через загрузку не прошёл ни один файл')
    assert.equal((await readdir(join(inputDir, 'sepia'))).length, 1)
  } finally {
    await comfy.close()
  }
})

test('регрессия 03.12 (видео): не хватило памяти карты — шаг failed «out_of_memory», отработанные секунды списаны, задача одна', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 1
  comfy.flags.gpuMs = 4200
  // Текст — как в журнале 03.12 (upscale-video): ComfyUI пишет тип исключения и сообщение PyTorch.
  comfy.flags.failWith = { exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device 0 would exceed allowed memory. (out of memory)\nCurrently allocated     : 71.82 MiB\nRequested               : 44.54 GiB' }
  try {
    const run = await oneRun()
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.failure, 'out_of_memory')
    assert.match(d.steps[0]!.error!, /out of memory/)
    assert.equal(comfy.prompts.length, 1, 'упавшую задачу второй раз не шлём')
    assert.equal(d.run.spentCredits, 5, 'карта считала 4,2 с — списано 5, а не 0')
    const ev = d.events.find((e) => e.type === 'step.failed')!
    assert.deepEqual([ev.payload.failure, ev.payload.gpuSeconds], ['out_of_memory', 4.2])
  } finally {
    await comfy.close()
  }
})

test('журнал: доля выполненных без остановленных человеком, цена выполненного со всеми тратами, p50 и p95 ближайшим рангом, сбои по видам', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const j = (await testDb())! // своя база: в общей лежат прогоны прошлых тестов
  try {
    const at = (secAgo: number) => new Date(Date.now() - secAgo * 1000)
    const mk = async (status: string, spent: number, createdAgo: number, doneAgo?: number) => {
      const r = await createRun(j.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
      await j.pool.query('UPDATE runs SET status = $2, spent_credits = $3, created_at = $4 WHERE id = $1', [r.id, status, spent, at(createdAgo)])
      if (doneAgo !== undefined) await j.pool.query("INSERT INTO events (run_id, type, created_at) VALUES ($1, 'run.succeeded', $2)", [r.id, at(doneAgo)])
      return r.id
    }
    const ev = (run: string, type: string, payload: object = {}) => j.pool.query('INSERT INTO events (run_id, type, payload) VALUES ($1, $2, $3)', [run, type, JSON.stringify(payload)])
    await mk('succeeded', 10, 100, 40) // 60 с до итога
    await mk('succeeded', 20, 300, 100) // 200 с
    const slow = await mk('succeeded', 5, 50, 20) // 30 с; ComfyUI молчал, воркер умирал, шаг отправлен дважды
    await ev(slow, 'run.waiting_comfy'); await ev(slow, 'run.reclaimed')
    await j.pool.query('UPDATE steps SET submissions = 2 WHERE run_id = $1', [slow])
    const oom = await mk('failed', 7, 400)
    await j.pool.query("UPDATE steps SET status = 'failed', failure = 'out_of_memory', error = 'ComfyUI: out of memory' WHERE run_id = $1", [oom])
    await ev(oom, 'step.failed', { seq: 1, failure: 'out_of_memory', gpuSeconds: 6.2 })
    await mk('cancelled', 3, 500)
    const asked = await mk('waiting_approval', 0, 30)
    await ev(asked, 'run.waiting_approval', { credits: 900 })
    await mk('succeeded', 9, 3 * 86400, 3 * 86400 - 10) // три дня назад: в «за сутки» не входит

    const day = await journal(j.pool, 1)
    assert.deepEqual(day.runs, { total: 6, succeeded: 3, failed: 1, cancelled: 1, open: 1 })
    assert.equal(day.doneShare, 3 / 5, 'остановленный человеком — вне знаменателя, ждущий согласия — в нём')
    assert.equal(day.counted, 5)
    assert.equal(day.gpuSeconds, 45)
    assert.equal(day.costPerDone, 15, 'все траты, включая упавший и остановленный, на число выполненных')
    assert.deepEqual(day.timeToDone, { p50: 60, p95: 200, n: 3 })
    assert.equal(day.asked, 1)
    assert.equal(day.resubmitted, 1)
    assert.deepEqual(day.incidents, { comfyDown: 1, reclaimed: 1, stopped: 1, overBudget: 1 })
    assert.equal(day.failures.length, 1)
    assert.deepEqual({ ...day.failures[0]!, last: day.failures[0]!.last.runId }, { failure: 'out_of_memory', steps: 1, runs: 1, gpuSeconds: 6.2, last: oom })
    assert.deepEqual(day.pipelines, [{ pipelineId: 'upscale', runs: 6, gpuSeconds: 45 }])
    assert.equal((await journal(j.pool, 0)).runs.total, 7, '0 — за всё время')

    // Тот же журнал по HTTP.
    const app = buildApp({ config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines }), catalog, pool: j.pool })
    const res = await app.inject({ method: 'GET', url: '/api/journal?days=1' })
    assert.equal(res.statusCode, 200)
    assert.equal(res.json().runs.total, 6)
    assert.equal((await app.inject({ method: 'GET', url: '/api/journal?days=-3' })).statusCode, 400)
    await app.close()
  } finally {
    await j.drop()
  }
})
