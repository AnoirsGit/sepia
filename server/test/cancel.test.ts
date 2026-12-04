// Шаг 4: «Стоп» доходит до карты (docs/steps/04-stop.md). Каждый тест — один вопрос из «Ответь себе» или одна гонка.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun, StopUnconfirmed } from '../src/execute.ts'
import { runOne, type WorkerOptions } from '../src/worker.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

type Fake = Awaited<ReturnType<typeof fakeComfyRun>>
let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
let app: ReturnType<typeof buildApp>
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-cancel-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png', 'c.png']) await writeFile(join(dataDir, 'uploads', f), PNG)
  if (db) app = buildApp({ config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9' }), catalog, pool: db.pool })
})
after(async () => { await db?.drop() })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const upscale = () => catalog.items.get('upscale')!.pipeline
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
const newRun = async (dir: string, items = ['a.png', 'b.png', 'c.png']) => {
  await clearLive()
  return createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items, save: { dir } }, 600)
}
const stop = (id: string) => app.inject({ method: 'POST', url: `/api/runs/${id}/cancel` })
const outDir = (dir: string) => readdir(join(dataDir, 'outputs', dir)).then((x) => x.sort()).catch(() => [] as string[])
const until = async (what: string, ok: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms
  while (!(await ok())) { if (Date.now() > end) throw new Error(`не дождался: ${what}`); await sleep(5) }
}

/** Воркер в этом же процессе: настоящий runOne с настоящим исполнителем, ComfyUI подставной. `cancelMs` — срок на подтверждение остановки. */
function worker(comfy: Fake, cancelMs = 2000): WorkerOptions & { logs: string[] } {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url, CANCEL_TIMEOUT_S: String(cancelMs / 1000) })
  const logs: string[] = []
  const log = (m: string) => logs.push(m)
  return {
    owner: 'w', leaseSeconds: 30, idleMs: 10, exclusive: true, stopPollMs: 15, log, logs,
    waiting: (e) => (e instanceof ComfyUnreachable ? e.message : null),
    work: (lease, alive, stopping) => executeRun({ pool: db!.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10), log, stop: stopping }, lease, alive),
  }
}
const take = async (owner = 'w') => (await claim(db!.pool, owner, 30, { exclusive: true }))!

test('«Стоп» до старта: прогон сразу cancelled, шаги cancelled, воркеру брать нечего, в ComfyUI ничего не ушло', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun()
  try {
    const run = await newRun('до-старта')
    const res = await stop(run.id)
    assert.equal(res.statusCode, 200)
    assert.deepEqual([res.json().status, res.json().cancelRequested], ['cancelled', true])
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['cancelled', 'cancelled', 'cancelled'])
    assert.deepEqual(detail.events.map((e) => e.type), ['run.queued', 'run.cancelled'])
    assert.equal(await claim(db.pool, 'w', 30, { exclusive: true }), null, 'отменённый прогон не берётся')
    assert.equal(comfy.prompts.length, 0)
  } finally {
    await comfy.close()
  }
})

test('«Стоп» посреди шага: задача на карте остановлена своим номером, списано только отработанное, следующие шаги не отправлены', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 60_000 }) // «минутная» задача: сама не закончится
  try {
    const run = await newRun('посреди')
    const w = worker(comfy)
    const going = runOne(db.pool, await take(), w)
    await until('первый шаг считается на карте', () => comfy.prompts.length === 1 && comfy.state(comfy.prompts[0]!.id) === 'in_progress')
    await sleep(120) // карта «поработала»
    const res = await stop(run.id)
    assert.equal(res.statusCode, 202, '«Стоп» принят, но ещё не выполнен')
    assert.equal(res.json().status, 'cancelling')
    assert.equal(await going, 'done')

    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.run.status, 'cancelled')
    assert.deepEqual(detail.steps.map((s) => s.status), ['cancelled', 'cancelled', 'cancelled'])
    assert.deepEqual(comfy.cancels, [comfy.prompts[0]!.id], 'остановлена ровно наша задача, по номеру')
    assert.deepEqual(comfy.forbidden, [], '/interrupt, /free и очередь не тронуты')
    assert.equal(comfy.state(comfy.prompts[0]!.id), 'stopped')
    assert.equal(comfy.prompts.length, 1, 'второй и третий шаг в ComfyUI не ушли')
    assert.equal(detail.run.spentCredits, 1, 'карта работала доли секунды — списан 1 кредит (вверх), а не цена целого шага')
    const types = detail.events.map((e) => e.type)
    assert.deepEqual(types.slice(types.indexOf('step.submitted')), ['step.submitted', 'run.cancel_requested', 'step.cancelled', 'run.cancelled'])
    const cancelled = detail.events.find((e) => e.type === 'step.cancelled')!
    assert.ok(Number(cancelled.payload.gpuSeconds) > 0 && Number(cancelled.payload.gpuSeconds) < 5, `время карты до остановки: ${cancelled.payload.gpuSeconds}`)
    assert.deepEqual(await outDir('посреди'), [], 'файлов нет: ни один шаг не закончен')
  } finally {
    await comfy.close()
  }
})

test('«Стоп», пока наша задача ждёт за чужой в очереди ComfyUI: снята наша, чужая считается дальше, списано 0', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 50 })
  try {
    const foreign = comfy.foreign(60_000) // владелец считает своё: карта занята
    const run = await newRun('за-чужой')
    const going = runOne(db.pool, await take(), worker(comfy))
    await until('наша задача встала в очередь ComfyUI', () => comfy.prompts.length === 1)
    assert.equal(comfy.state(comfy.prompts[0]!.id), 'pending')
    assert.equal((await stop(run.id)).statusCode, 202)
    assert.equal(await going, 'done')

    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.run.status, 'cancelled')
    assert.deepEqual(comfy.cancels, [comfy.prompts[0]!.id])
    assert.deepEqual(comfy.forbidden, [])
    assert.equal(comfy.state(foreign), 'in_progress', 'чужая задача цела и считается')
    assert.equal(comfy.state(comfy.prompts[0]!.id), 'absent', 'нашей в очереди больше нет')
    assert.equal(detail.run.spentCredits, 0, 'карта нашу задачу не считала')
  } finally {
    await comfy.close()
  }
})

test('гонка «стоп» и «готово»: задача успела досчитаться — её результат не теряется, остальные шаги не идут, итог cancelled', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 40 })
  try {
    const run = await newRun('успела')
    const w = worker(comfy)
    const lease = await take()
    // Первый шаг отправлен, и исполнитель «отвлёкся»: задача досчитывается у ComfyUI, пока человек тянется к «Стоп».
    await executeRun({ pool: db.pool, config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url }), catalog, comfy: new ComfyClient(comfy.url, 10) }, lease, () => comfy.prompts.length === 0)
    await until('первая задача готова', () => comfy.state(comfy.prompts[0]!.id) === 'completed')
    assert.equal((await stop(run.id)).statusCode, 202)
    assert.equal(await runOne(db.pool, lease, w), 'done')

    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.run.status, 'cancelled')
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'cancelled', 'cancelled'], 'досчитанное сохранено')
    assert.deepEqual(await outDir('успела'), ['a__upscale.png'])
    assert.equal(detail.run.spentCredits, 3, 'за досчитанный шаг списано полностью')
    assert.deepEqual(comfy.cancels, [], 'останавливать было нечего')
    assert.equal(comfy.prompts.length, 1)
  } finally {
    await comfy.close()
  }
})

test('гонка наоборот: прогон закончился раньше «стопа» — отказ 409, прогон остаётся succeeded', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 5 })
  try {
    const run = await newRun('уже-готово', ['a.png'])
    assert.equal(await runOne(db.pool, await take(), worker(comfy)), 'done')
    const res = await stop(run.id)
    assert.equal(res.statusCode, 409)
    assert.equal(res.json().error, 'already_finished')
    assert.equal((await getRun(db.pool, run.id))!.run.status, 'succeeded')
    assert.equal((await stop('00000000-0000-0000-0000-00000000dead')).statusCode, 404)
  } finally {
    await comfy.close()
  }
})

test('«стоп» выиграл гонку у «готово»: воркер досчитал всё, но закончить succeeded уже не может — итог cancelled', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 5 })
  try {
    const run = await newRun('в-последний-момент', ['a.png'])
    const w = worker(comfy)
    const real = w.work
    // «Стоп» приходит после последнего шага, но до записи «прогон готов»; воркер его заметить не успел.
    w.work = async (lease, alive) => { await real(lease, alive, () => false); assert.equal((await stop(run.id)).statusCode, 202) }
    assert.equal(await runOne(db.pool, await take(), w), 'done')
    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.run.status, 'cancelled', 'человеку обещали «стоп» — итог не succeeded')
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded'], 'готовый шаг остаётся готовым')
    assert.deepEqual(await outDir('в-последний-момент'), ['a__upscale.png'])
  } finally {
    await comfy.close()
  }
})

for (const mode of ['ignore', 'drop'] as const) {
  test(`провайдер молчит на отмену (${mode === 'ignore' ? 'принял «стоп», но не остановил' : 'рвёт соединение'}): по сроку прогон уходит в failed, шаг unknown`, async (t) => {
    if (!db) return t.skip(SKIP_NO_DB)
    const comfy = await fakeComfyRun({ ms: 60_000 })
    try {
      const run = await newRun(`молчит-${mode}`, ['a.png'])
      comfy.flags.cancelMode = mode
      const w = worker(comfy, 300) // срок на подтверждение — 0,3 с
      const going = runOne(db.pool, await take(), w)
      await until('шаг на карте', () => comfy.prompts.length === 1 && comfy.state(comfy.prompts[0]!.id) === 'in_progress')
      const t0 = Date.now()
      assert.equal((await stop(run.id)).statusCode, 202)
      assert.equal(await going, 'done')
      assert.ok(Date.now() - t0 >= 280 && Date.now() - t0 < 3000, `ждали срок, а не вечно: ${Date.now() - t0} мс`)
      const detail = (await getRun(db.pool, run.id))!
      assert.equal(detail.run.status, 'failed')
      assert.match(detail.run.error!, /не подтвердил остановку/)
      assert.equal(detail.steps[0]!.status, 'unknown', 'задача могла остаться на карте — исход шага неизвестен')
      assert.ok(comfy.cancels.length >= 1)
      assert.deepEqual(comfy.forbidden, [], 'и тут без /interrupt')
    } finally {
      await comfy.close()
    }
  })
}

test('воркер умер после «Стоп»: следующий воркер доводит отмену (гасит задачу), а не продолжает прогон', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 60_000 })
  try {
    const run = await newRun('умер-после-стоп')
    const first = await take('first')
    // Первый воркер отправил шаг и умер; «Стоп» нажали уже после его смерти.
    await executeRun({ pool: db.pool, config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url }), catalog, comfy: new ComfyClient(comfy.url, 10) }, first, () => comfy.prompts.length === 0)
    assert.equal((await stop(run.id)).json().status, 'cancelling')
    assert.equal((await stop(run.id)).statusCode, 202, 'повторный «Стоп» — тот же ответ, не ошибка')
    await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
    const second = await take('second')
    assert.equal(second.runId, run.id, 'прогон в cancelling с истёкшей арендой берётся')
    assert.equal(second.cancelling, true, 'и воркер сразу знает, что его просили остановить')
    assert.equal(await runOne(db.pool, second, worker(comfy)), 'done')
    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.run.status, 'cancelled')
    assert.deepEqual(comfy.cancels, [comfy.prompts[0]!.id])
    assert.equal(comfy.prompts.length, 1, 'новых задач второй воркер не ставил')
    assert.equal(detail.events.filter((e) => e.type === 'run.cancel_requested').length, 1, 'повторный «Стоп» второго события не пишет')
    // Опоздавший первый воркер закончить прогон по-своему не может.
    assert.equal(await finish(db.pool, first, { status: 'succeeded' }), false)
  } finally {
    await comfy.close()
  }
})

test('«Стоп» для прогона в очереди, у которого задача осталась на карте (его отпустили): не cancelled сразу, а cancelling — гасит воркер', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 60_000 })
  try {
    const run = await newRun('отпущен')
    const first = await take('first')
    await executeRun({ pool: db.pool, config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url }), catalog, comfy: new ComfyClient(comfy.url, 10) }, first, () => comfy.prompts.length === 0)
    const { release } = await import('../src/lease.ts')
    assert.equal(await release(db.pool, first, 'пауза до 03:00'), true) // прогон снова queued, а задача на карте идёт
    const res = await stop(run.id)
    assert.equal(res.statusCode, 202)
    assert.equal(res.json().status, 'cancelling', 'сервер ComfyUI не зовёт: гасить задачу будет воркер')
    const second = await take('second')
    assert.equal(second.runId, run.id, 'cancelling без аренды берётся сразу')
    assert.equal(await runOne(db.pool, second, worker(comfy)), 'done')
    assert.equal((await getRun(db.pool, run.id))!.run.status, 'cancelled')
    assert.deepEqual(comfy.cancels, [comfy.prompts[0]!.id])
  } finally {
    await comfy.close()
  }
})

test('StopUnconfirmed — отдельная ошибка, а не «нет связи»: воркер прогон не отпускает в очередь', () => {
  assert.ok(!(new StopUnconfirmed('x') instanceof ComfyUnreachable))
})
