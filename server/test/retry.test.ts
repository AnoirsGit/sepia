// Шаг 13з: лестница повторов (docs/steps/13h-retry-ladder.md). Сбой шага — больше не всегда провал: у каждого вида
// сбоя свой ответ (повтор полегче, повтор с паузой, один повтор, никогда), у повторов потолок, и каждый повтор оставляет
// запись. Как и в шаге 6, проверяется итог, а не путь: сколько задач получил ComfyUI, с какими значениями, что в журнале.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish, finishCancelled } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { checkAgainstWorkflow, loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { backoffMs, RETRY, rungValues } from '../src/retry.ts'
import { FAILURES, type LadderRung, type RunDetail } from '../../shared/types.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-retry-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

// Паузы перед повтором в тестах — десятки миллисекунд: проверяем, что пауза есть и в границах, а не ждём её.
const FAST = { RETRY_BASE_MS: '20', RETRY_CAP_MS: '80' }
const deps = (comfyUrl: string, env: Record<string, string> = {}) => ({
  pool: db!.pool, catalog, comfy: new ComfyClient(comfyUrl, 10),
  config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl, ...FAST, ...env }),
})
const pipe = (id: string) => catalog.items.get(id)!.pipeline
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
const oneRun = (id = 'seedvr2-image', budget = 600) => createRun(db!.pool, pipe(id), { pipelineId: id, params: {}, items: ['a.png'] }, budget)
const OOM = { exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device 0 would exceed allowed memory. (out of memory)' }
const retries = (d: RunDetail) => d.events.filter((e) => e.type === 'step.retrying')
/** Входы ноды графа по заголовку — так же, как их адресует pipeline.json. */
const node = (prompt: any, title: string) => (Object.values(prompt) as any[]).find((n) => n._meta?.title === title).inputs

test('политика: у каждого вида сбоя свой ответ; закрытый список целиком, без «прочего»', () => {
  assert.deepEqual(Object.keys(RETRY).sort(), [...FAILURES].sort(), 'новый вид сбоя без правила повтора не соберётся')
  assert.deepEqual(Object.fromEntries(FAILURES.map((f) => [f, RETRY[f].how])), {
    input_too_large: 'never', input_changed: 'never', graph_rejected: 'never',
    out_of_memory: 'ladder', execution_error: 'once', interrupted: 'backoff', deadline: 'never',
    no_result: 'never', provider_error: 'backoff', outcome_unknown: 'human', internal: 'never',
  })
  // Задача у ComfyUI уже кончилась ошибкой — следующая отправка новая; при сбое служебного вызова она могла досчитаться.
  assert.equal(RETRY.out_of_memory.fresh, true)
  assert.equal(RETRY.interrupted.fresh, true)
  assert.equal(RETRY.provider_error.fresh, false)
})

test('экспонента с джиттером: пауза случайна от нуля до min(потолок, база · 2^n)', () => {
  assert.equal(backoffMs(0, 1000, 30_000, () => 0), 0)
  assert.equal(backoffMs(0, 1000, 30_000, () => 0.5), 500)
  assert.equal(backoffMs(3, 1000, 30_000, () => 0.5), 4000, 'третья пауза — до 8 с')
  assert.equal(backoffMs(10, 1000, 30_000, () => 0.999), 29_970, 'без потолка десятая ждала бы до 17 минут')
})

test('ступень: число — как есть, «-50%» — от значения на прошлой ступени, до чётного и в пределах параметра', () => {
  const p = pipe('seedvr2-video')
  assert.deepEqual(rungValues(p, { tile: '-50%' }, { tile: 1024, resolution: 1080 }), { tile: 512 })
  assert.deepEqual(rungValues(p, { tile: '-50%', resolution: '-25%' }, { tile: 512, resolution: 1080 }), { tile: 256, resolution: 810 })
  assert.deepEqual(rungValues(p, { tile: '-50%' }, { tile: 256 }), { tile: 256 }, 'ниже min параметра не опускается')
  assert.deepEqual(rungValues(p, { tile: 512 }, { tile: 1024 }), { tile: 512 }, 'как в примере из задачи: {tile: 512}')
})

test('лестница в pipeline.json проверяется при загрузке: ключи — настоящие параметры, проценты — только у целых', () => {
  const lp = catalog.items.get('seedvr2-image')!
  assert.deepEqual(checkAgainstWorkflow(lp.pipeline, lp.workflow), [], 'встроенная лестница корректна')
  const ladder: LadderRung[] = [{ нет: 1 }, { image: 'x.png' }, { color: '-25%' }, {}]
  const bad = { ...lp.pipeline, ladder }
  const errors = checkAgainstWorkflow(bad, lp.workflow)
  assert.ok(errors.some((e) => /ступень 1.*«нет»/.test(e)), errors.join('\n'))
  assert.ok(errors.some((e) => /ступень 2.*файловый/.test(e)), errors.join('\n'))
  assert.ok(errors.some((e) => /ступень 3.*процент/.test(e)), errors.join('\n'))
  assert.ok(errors.some((e) => /ступень 4.*пустая/.test(e)), errors.join('\n'))
  // `also`: один параметр — несколько входов графа (тайл и кодирования, и сборки VAE). Вход, которого нет, — ошибка.
  const also = { ...lp.pipeline, params: lp.pipeline.params.map((x) => (x.name === 'tile' ? { ...x, also: [{ node: 'VAE model', input: 'нет_входа' }] } : x)) }
  assert.ok(checkAgainstWorkflow(also, lp.workflow).some((e) => /«tile».*нет входа «нет_входа»/.test(e)))
})

test('ПРИЁМКА: нехватка памяти дважды, потом успех — три попытки, итог со 2-й ступени, шаг один, записи о каждой попытке', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 2
  comfy.flags.failWith = OOM
  try {
    const run = await oneRun()
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps.length, 1, 'повтор не создаёт второй шаг')
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.equal(comfy.prompts.length, 3, 'три попытки — три задачи в ComfyUI')
    assert.equal(new Set(comfy.prompts.map((p) => p.id)).size, 3, 'у каждой попытки свой номер задачи')
    // Что ушло на карту: тайлы VAE 1024 → 512 → 256 (и кодирование, и сборка), короткая сторона на 2-й ступени −25%.
    assert.deepEqual(comfy.prompts.map((p) => [node(p.prompt, 'VAE model').encode_tile_size, node(p.prompt, 'VAE model').decode_tile_size]), [[1024, 1024], [512, 512], [256, 256]])
    assert.deepEqual(comfy.prompts.map((p) => node(p.prompt, 'SeedVR2').resolution), [1440, 1440, 1080])
    // Запись о каждой упавшей попытке: причина, номер, какая ступень дальше и с какими значениями.
    assert.deepEqual(retries(d).map((e) => [e.payload.try, e.payload.failure, e.payload.how, e.payload.rung]), [[1, 'out_of_memory', 'ladder', 1], [2, 'out_of_memory', 'ladder', 2]])
    assert.deepEqual(retries(d)[1]!.payload.values, { tile: 256, resolution: 1080 })
    assert.match(String(retries(d)[0]!.payload.error), /out of memory/)
    // В результате видно, что он со 2-й ступени, а не с параметров запроса.
    assert.deepEqual(d.steps[0]!.result!.ladder, { rung: 2, values: { tile: 256, resolution: 1080 } })
    // Две упавшие попытки по 2,5 с карты — по 3, готовая — 3: всё, что карта отработала, списано, бронь пересчитана.
    assert.equal(d.run.spentCredits, 9)
  } finally {
    await comfy.close()
  }
})

test('граф не принят — повтора нет: одна отправка, шаг failed «graph_rejected», записи о повторе нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.rejectGraph = 5
  try {
    const run = await oneRun()
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.failure, 'graph_rejected')
    assert.equal(comfy.counts.rejected, 1, 'граф отправлен один раз: тот же граф не пройдёт и во второй')
    assert.equal(retries(d).length, 0)
    assert.equal(d.run.spentCredits, 0)
  } finally {
    await comfy.close()
  }
})

test('упор в потолок попыток: третья нехватка памяти — провал с причиной, четвёртой отправки нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 10
  comfy.flags.failWith = OOM
  try {
    const run = await oneRun()
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(comfy.prompts.length, 3, 'не больше трёх попыток на шаг')
    assert.equal(d.steps[0]!.failure, 'out_of_memory')
    assert.match(d.steps[0]!.error!, /повтора не будет: попыток 3 из 3/)
    assert.equal(retries(d).length, 2)
    const failed = d.events.find((e) => e.type === 'step.failed')!
    assert.deepEqual([failed.payload.failure, failed.payload.tries], ['out_of_memory', 3])
    assert.equal(d.run.spentCredits, 9, 'все три попытки списаны')
  } finally {
    await comfy.close()
  }
})

test('упор в потолок секунд карты: повтор не влезает в лимит прогона — провал с причиной, повтора нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 1
  comfy.flags.failWith = OOM
  comfy.flags.gpuMs = 60_000 // карта считала минуту, прежде чем кончилась память
  try {
    const run = await oneRun('seedvr2-image', 30)
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(comfy.prompts.length, 1)
    assert.equal(d.steps[0]!.failure, 'out_of_memory')
    assert.match(d.steps[0]!.error!, /повтора не будет: .*бюджет/)
    assert.equal(retries(d).length, 0)
    assert.equal(d.run.spentCredits, 60, 'отработанная минута списана, бронь снята')
  } finally {
    await comfy.close()
  }
})

test('нет лестницы у пайплайна — нехватку памяти не повторяем (апскейл: его нода сама дробит тайлы 512 → 128)', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 1
  comfy.flags.failWith = OOM
  try {
    const run = await oneRun('upscale')
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(comfy.prompts.length, 1)
    assert.match(d.steps[0]!.error!, /лестницы у пайплайна нет/)
  } finally {
    await comfy.close()
  }
})

test('ошибка исполнения: один повтор с теми же параметрами; вторая подряд — провал', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 1 // текст без «out of memory» — execution_error
  try {
    const run = await oneRun()
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.equal(comfy.prompts.length, 2)
    assert.deepEqual(comfy.prompts[1]!.prompt, comfy.prompts[0]!.prompt, 'граф тот же до последнего значения')
    assert.deepEqual(retries(d).map((e) => [e.payload.failure, e.payload.how, e.payload.delayMs]), [['execution_error', 'once', 0]])
    assert.equal(d.steps[0]!.result!.ladder, undefined, 'ступени не было')

    comfy.flags.failNext = 5
    await clearLive()
    const again = await oneRun()
    const lease2 = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease2, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease2, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const d2 = (await getRun(db.pool, again.id))!
    assert.equal(comfy.prompts.length, 4, 'второй прогон — две отправки, не три')
    assert.equal(d2.steps[0]!.failure, 'execution_error')
    assert.match(d2.steps[0]!.error!, /повтор с теми же параметрами уже был/)
  } finally {
    await comfy.close()
  }
})

test('служебный вызов сбоил при скачивании: повтор после паузы забирает готовый файл, а не считает заново', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.failView = 1
  try {
    const run = await oneRun('upscale')
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.equal(comfy.prompts.length, 1, 'задача досчиталась — второй раз на карту не идёт: сверка, а не новая отправка')
    const r = retries(d)
    assert.deepEqual(r.map((e) => [e.payload.failure, e.payload.how]), [['provider_error', 'backoff']])
    assert.ok(Number(r[0]!.payload.delayMs) >= 0 && Number(r[0]!.payload.delayMs) <= 20, 'первая пауза — от 0 до базы')
  } finally {
    await comfy.close()
  }
})

test('задачу прервали в ComfyUI не мы: повтор после паузы — новой отправкой, с новым номером', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.interruptNext = 1
  try {
    const run = await oneRun('upscale')
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.equal(comfy.prompts.length, 2)
    assert.notEqual(comfy.prompts[0]!.id, comfy.prompts[1]!.id)
    assert.deepEqual(retries(d).map((e) => [e.payload.failure, e.payload.how]), [['interrupted', 'backoff']])
    assert.equal(d.run.spentCredits, 6, 'прерванная попытка считалась 2,5 с — списана')
  } finally {
    await comfy.close()
  }
})

test('«Стоп» в паузе перед повтором: шаг остановлен, новой задачи на карте нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  comfy.flags.interruptNext = 1
  try {
    const run = await oneRun('upscale')
    const lease = await take()
    let retried = false
    const d0 = deps(comfy.url, { RETRY_BASE_MS: '400', RETRY_CAP_MS: '400' })
    // «Стоп» нажат, как только повтор записан: исполнитель в это время ждёт паузу.
    await assert.rejects(executeRun({ ...d0, log: (m: string) => { if (/повтор/.test(m)) retried = true }, stop: () => retried }, lease, () => true), /остановлен по «Стоп»/)
    await db.pool.query("UPDATE runs SET status = 'cancelling' WHERE id = $1", [run.id])
    await finishCancelled(db.pool, lease)
    const d = (await getRun(db.pool, run.id))!
    assert.equal(comfy.prompts.length, 1, 'повтор не ушёл на карту')
    assert.equal(d.steps[0]!.status, 'cancelled')
    assert.equal(retries(d).length, 1)
  } finally {
    await comfy.close()
  }
})

// ——— настоящий kill -9 посреди повторов (обвязка шага 3) ———

const WORKER = new URL('../src/worker-main.ts', import.meta.url).pathname
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function startWorker(env: Record<string, string>, name: string) {
  const child: ChildProcess = spawn(process.execPath, [WORKER], { env: { ...process.env, ...env, WORKER_NAME: name }, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  const exited = new Promise<void>((r) => child.once('exit', () => r()))
  const claimed = new Promise<boolean>((resolve) => {
    const seen = (b: Buffer) => { out += b.toString(); if (/взял прогон/.test(out)) resolve(true) }
    child.stdout!.on('data', seen)
    child.stderr!.on('data', (b: Buffer) => { out += b.toString() })
    void exited.then(() => resolve(false))
  })
  return { child, claimed, exited, log: () => out }
}

test('kill -9 воркера посреди повторов: шаг один, задач в ComfyUI три, записей о повторе две, итог со 2-й ступени', { timeout: 180_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 5 })
  comfy.flags.failNext = 2
  comfy.flags.failWith = OOM
  try {
    await clearLive()
    const run = await oneRun()
    const env = {
      DATABASE_URL: db.url, COMFY_URL: comfy.url, DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines,
      MINE_PIPELINES_DIR: join(dataDir, 'нет-своих'), SEPIA_ROOTS: join(dataDir, 'нет-roots.json'),
      EXECUTOR_NAME: `повторы-${process.pid}`, COMFY_POLL_MS: '10', ...FAST,
    }
    // Каждая задача «длится» четыре жизни воркера: три задачи — не меньше двенадцати жизней, все убийства — посреди прогона.
    comfy.flags.needTicks = 4
    const KILLS = 12
    let killedMidRun = 0
    for (let k = 1; k <= KILLS; k++) {
      const w = startWorker(env, `жертва-${k}`)
      assert.equal(await w.claimed, true, `воркер ${k} не взял прогон:\n${w.log()}`)
      await sleep(Math.random() * 80) // случайный момент: сверка, отправка, ожидание, запись повтора, скачивание, запись шага
      w.child.kill('SIGKILL')
      await w.exited
      comfy.tick()
      const { rows } = await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [run.id])
      if (rows[0]!.status === 'running') killedMidRun++
      await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1 AND status = 'running'", [run.id])
    }
    assert.equal(killedMidRun, KILLS, 'все убийства пришлись на идущий прогон')
    comfy.flags.needTicks = 0
    const last = startWorker(env, 'последний')
    const deadline = Date.now() + 60_000
    let status = 'running'
    while (Date.now() < deadline) {
      status = (await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [run.id])).rows[0]!.status
      if (status !== 'running' && status !== 'queued') break
      await sleep(50)
    }
    last.child.kill('SIGTERM')
    await last.exited

    const d = (await getRun(db.pool, run.id))!
    assert.equal(status, 'succeeded', `прогон: ${status} ${d.run.error ?? ''}\n${last.log()}`)
    assert.equal((await db.pool.query<{ n: number }>('SELECT count(*)::int AS n FROM steps WHERE run_id = $1 AND seq > 0', [run.id])).rows[0]!.n, 1, 'дубля шага нет')
    assert.equal(comfy.prompts.length, 3, `задач в ComfyUI: ${comfy.prompts.length}`)
    assert.equal(new Set(comfy.prompts.map((p) => p.id)).size, 3)
    assert.deepEqual(retries(d).map((e) => e.payload.try), [1, 2], 'каждая упавшая попытка записана ровно один раз')
    assert.deepEqual(node(comfy.prompts[2]!.prompt, 'VAE model').decode_tile_size, 256, 'последняя задача — со 2-й ступени')
    assert.deepEqual(d.steps[0]!.result!.ladder, { rung: 2, values: { tile: 256, resolution: 1080 } })
    assert.equal(d.run.spentCredits, 9, 'каждая попытка списана один раз')
    t.diagnostic(`убийств: ${KILLS}, задач: ${comfy.prompts.length}, отправок шага: ${(await db.pool.query<{ submissions: number }>('SELECT submissions FROM steps WHERE run_id = $1 AND seq = 1', [run.id])).rows[0]!.submissions}`)
  } finally {
    await comfy.close()
  }
})
