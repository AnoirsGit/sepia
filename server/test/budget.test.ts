// Шаг 5: границы — оценка, бронь, срок шага и согласие (docs/steps/05-boundaries.md).
// Тесты из «Попроси Claude»: гонка двух воркеров за остаток; согласие с чужим хэшом отклонено; бронь не прошла
// посреди прогона — он ждёт согласия. Остальные — вопросы «Ответь себе» и случаи, которые легко сломать.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { claim, reserve, writeStep, type Lease } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun, stepLimitMs } from '../src/execute.ts'
import { runOne, type WorkerOptions } from '../src/worker.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

type Fake = Awaited<ReturnType<typeof fakeComfyRun>>
const MODEL = '4x-UltraSharp.pth'
let db: TestDb | null = null
let catalog: Catalog
let edited: Catalog // тот же каталог, но граф апскейла поправлен
let dataDir: string
let env: Record<string, string>
let app: ReturnType<typeof buildApp>

/** Заголовок PNG нужного размера: оценке хватает ширины и высоты, сама картинка ей не нужна. */
function pngOf(width: number, height: number): Buffer {
  const b = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0)
  b.writeUInt32BE(13, 8); b.write('IHDR', 12, 'latin1'); b.writeUInt32BE(width, 16); b.writeUInt32BE(height, 20)
  return b
}

before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  const lp = catalog.items.get('upscale')!
  edited = { items: new Map(catalog.items), problems: [] }
  edited.items.set('upscale', { pipeline: lp.pipeline, workflow: { ...structuredClone(lp.workflow), 99: { class_type: 'Note', inputs: { text: 'граф поправили' } } } })
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-budget-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png', 'c.png']) await writeFile(join(dataDir, 'uploads', f), PNG)
  await writeFile(join(dataDir, 'uploads', 'six-mp.png'), pngOf(3000, 2000))
  await mkdir(join(dataDir, 'models', 'upscale_models'), { recursive: true })
  for (const m of [MODEL, '4xLSDIR.pth']) await writeFile(join(dataDir, 'models', 'upscale_models', m), 'x')
  env = { DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', MODELS_ROOT: join(dataDir, 'models'), SEPIA_ROOTS: join(dataDir, 'нет-roots.json') }
  if (db) app = buildApp({ config: loadConfig(env), catalog, pool: db.pool })
})
after(async () => { await db?.drop() })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const pool = () => db!.pool
/** Прошлые тесты не должны влиять на оценку и на очередь: история забыта, живых прогонов нет. */
const fresh = async () => {
  await pool().query("UPDATE steps SET result = result - 'est' WHERE result ? 'est'")
  await pool().query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
}
const post = (a: ReturnType<typeof buildApp>, url: string, payload: object = {}) => a.inject({ method: 'POST', url: `/api${url}`, payload })
const body = (items = ['a.png', 'b.png', 'c.png'], budgetCredits?: number) => ({ pipelineId: 'upscale', params: { model: MODEL }, items, ...(budgetCredits === undefined ? {} : { budgetCredits }) })
const detail = async (id: string) => (await getRun(pool(), id))!
/** Последний вопрос человеку: сколько нужно, на какой отпечаток и почему. */
const ask = async (id: string) => (await detail(id)).events.filter((e) => e.type === 'run.waiting_approval').at(-1)!.payload as { credits: number; paramsHash: string; budget: number; spent: number; reason: string }
const types = async (id: string) => (await detail(id)).events.map((e) => e.type)

function worker(comfy: Fake, opts: { catalog?: Catalog; env?: Record<string, string> } = {}): WorkerOptions {
  const config = loadConfig({ ...env, COMFY_URL: comfy.url, ...(opts.env ?? {}) })
  return {
    owner: 'w', leaseSeconds: 30, idleMs: 10, exclusive: true, stopPollMs: 15,
    waiting: (e) => (e instanceof ComfyUnreachable ? e.message : null),
    work: (lease, alive, stopping) => executeRun({ pool: pool(), config, catalog: opts.catalog ?? catalog, comfy: new ComfyClient(comfy.url, 10), stop: stopping }, lease, alive),
  }
}
const take = async (owner = 'w') => (await claim(pool(), owner, 30, { exclusive: true }))!
const spent = async (id: string) => (await pool().query<{ spent_credits: number }>('SELECT spent_credits FROM runs WHERE id = $1', [id])).rows[0]!.spent_credits

test('бронь: двое хотят потратить остаток — проходит один; «прочитал, сравнил, записал» пускает обоих', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const upscale = catalog.items.get('upscale')!.pipeline
  /** Держим строку прогона, запускаем обоих, отпускаем: оба приходят к записи одновременно. */
  const together = async (id: string, each: () => Promise<unknown>) => {
    const c = await pool().connect()
    try {
      await c.query('BEGIN')
      await c.query('SELECT 1 FROM runs WHERE id = $1 FOR UPDATE', [id])
      const both = [each(), each()]
      await sleep(40)
      await c.query('COMMIT')
      return await Promise.all(both)
    } finally { c.release() }
  }
  for (let round = 0; round < 10; round++) {
    await fresh()
    const run = await createRun(pool(), upscale, body(['a.png', 'b.png']), 10) // бюджет 10, каждому шагу нужно 6
    const lease = await take()
    let seq = 0
    const got = await together(run.id, () => reserve(pool(), lease, ++seq, 6))
    assert.deepEqual([...got].sort(), ['ok', 'over'], `круг ${round}`)
    assert.equal(await spent(run.id), 6)
  }
  // Для сравнения — наивная проверка в два захода: оба прочитали 0, оба записали. Бюджет 10, потрачено 12.
  await fresh()
  const run = await createRun(pool(), upscale, body(['a.png', 'b.png']), 10)
  let read = 0
  let go: () => void = () => {}
  const bothRead = new Promise<void>((r) => { go = r })
  const naive = async () => {
    const { rows } = await pool().query('SELECT spent_credits, budget_credits FROM runs WHERE id = $1', [run.id])
    if (++read === 2) go()
    await bothRead // между чтением и записью успел вклиниться второй
    if (rows[0].spent_credits + 6 > rows[0].budget_credits) return false
    await pool().query('UPDATE runs SET spent_credits = spent_credits + 6 WHERE id = $1', [run.id])
    return true
  }
  assert.deepEqual(await Promise.all([naive(), naive()]), [true, true])
  assert.equal(await spent(run.id), 12, 'наивная проверка пробила бюджет')
})

test('бронь не берётся дважды, расчёт по факту возвращает разницу, чужая аренда брони не получает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const run = await createRun(pool(), catalog.items.get('upscale')!.pipeline, body(['a.png']), 100)
  const lease = await take()
  assert.equal(await reserve(pool(), lease, 1, 8), 'ok')
  assert.equal(await spent(run.id), 8, 'бронь списана вперёд')
  // Воркер умер и шаг начат заново: бронь уже лежит в строке шага — второй раз не берётся.
  assert.equal(await reserve(pool(), lease, 1, 8), 'ok')
  assert.equal(await spent(run.id), 8)
  // Карта отработала 2,5 секунды: вместо брони 8 остаётся факт 3 (вверх до кредита).
  assert.equal(await writeStep(pool(), lease, 1, { status: 'succeeded', result: { gpuSeconds: 2.5 } }, { type: 'step.succeeded' }, 2.5), true)
  assert.equal(await spent(run.id), 3)
  assert.equal((await pool().query('SELECT reserved_credits FROM steps WHERE run_id = $1 AND seq = 1', [run.id])).rows[0].reserved_credits, 0)
  // Опоздавший воркер (номер попытки старый) брони не получает и бюджет не трогает.
  const stale: Lease = { ...lease, attempt: lease.attempt - 1 }
  assert.equal(await reserve(pool(), stale, 1, 8), 'lost')
  assert.equal(await spent(run.id), 3)
})

test('оценка по своей истории и мегапикселям: медиана секунд на мегапиксель, у каждой модели своя; мало истории — число из описания', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const quote = async (model = MODEL) => (await post(app, '/quote', { pipelineId: 'upscale', params: { model }, items: ['six-mp.png'] })).json()
  const none = await quote()
  assert.deepEqual([none.credits, none.basis, none.samples], [8, 'manifest', 0], 'истории нет — estSeconds из описания пайплайна')

  // История: прогон на этой модели, пять шагов. Четыре — 2 секунды на мегапиксель, пятый — холодный старт, в десять раз дольше.
  const old = await createRun(pool(), catalog.items.get('upscale')!.pipeline, body(['a.png', 'a.png', 'a.png', 'a.png', 'a.png']), 600)
  const done = (seq: number, gpuSeconds: number, units: number) => pool().query(
    "UPDATE steps SET status = 'succeeded', result = $3 WHERE run_id = $1 AND seq = $2", [old.id, seq, JSON.stringify({ gpuSeconds, est: { units, key: MODEL } })])
  await done(1, 4, 2); await done(2, 8, 4)
  assert.equal((await quote()).basis, 'manifest', 'двух шагов мало: истории не верим')
  await done(3, 2, 1); await done(4, 6, 3); await done(5, 40, 2)
  const q = await quote()
  // 6 мегапикселей × 2 с = 12: медиана не поддалась на холодный старт (среднее дало бы 5,6 с на мегапиксель и 34 с).
  assert.deepEqual([q.credits, q.seconds, q.basis, q.samples], [12, 12, 'history', 5])
  assert.equal((await quote('4xLSDIR.pth')).basis, 'manifest', 'у другой модели своей истории нет')
})

test('оценка выше лимита: прогон ждёт согласия, воркер его не берёт; согласие с чужим хэшом отклонено; своё — одноразовое', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun()
  t.after(() => comfy.close())
  const made = await post(app, '/runs', body(['a.png', 'b.png', 'c.png'], 10)) // три шага по 8 с — 24 при лимите 10
  assert.equal(made.statusCode, 201)
  const run = made.json()
  assert.equal(run.status, 'waiting_approval')
  const q = await ask(run.id)
  assert.deepEqual([q.credits, q.budget, q.spent], [24, 10, 0])
  assert.equal(await claim(pool(), 'w', 30, { exclusive: true }), null, 'воркеру брать нечего')

  // «Да» на другой запуск: выдуманный отпечаток и настоящий отпечаток другого прогона.
  const other = (await post(app, '/runs', body(['a.png', 'b.png'], 10))).json()
  for (const hash of ['0'.repeat(64), (await ask(other.id)).paramsHash]) {
    const no = await post(app, `/runs/${run.id}/approve`, { paramsHash: hash })
    assert.equal(no.statusCode, 409)
    assert.equal(no.json().error, 'approval_mismatch')
  }
  assert.equal((await post(app, `/runs/${run.id}/approve`, {})).statusCode, 400)
  assert.equal((await detail(run.id)).run.status, 'waiting_approval', 'отказ ничего не поменял')
  assert.equal(comfy.prompts.length, 0)
  await pool().query("UPDATE runs SET status = 'cancelled' WHERE id = $1", [other.id])

  const yes = await post(app, `/runs/${run.id}/approve`, { paramsHash: q.paramsHash })
  assert.equal(yes.statusCode, 200)
  assert.deepEqual([yes.json().status, yes.json().budgetCredits], ['queued', 24], 'лимит прогона поднят до одобренного потолка')
  const again = await post(app, `/runs/${run.id}/approve`, { paramsHash: q.paramsHash })
  assert.deepEqual([again.statusCode, again.json().error], [409, 'not_waiting'], 'второе «да» на тот же вопрос не нужно')

  assert.equal(await runOne(pool(), await take(), worker(comfy)), 'done')
  const d = await detail(run.id)
  assert.equal(d.run.status, 'succeeded')
  assert.equal(comfy.prompts.length, 3)
  assert.equal(d.run.spentCredits, 9, 'списано по факту (3 шага по 2,5 с), а не по брони')
  const ev = d.events.map((e) => e.type)
  assert.equal(ev.filter((x) => x === 'approval.granted').length, 1)
  assert.equal(ev.filter((x) => x === 'approval.used').length, 1, 'согласие потрачено один раз')
})

test('изменённый граф старое согласие не принимает: ни при ответе, ни при старте', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun()
  t.after(() => comfy.close())
  const appEdited = buildApp({ config: loadConfig(env), catalog: edited, pool: pool() })

  // 1. Спросили про один граф, а пока человек думал, граф поправили. «Да» на старый вопрос не проходит, вопрос задаётся заново.
  const a = (await post(app, '/runs', body(['a.png', 'b.png'], 10))).json()
  const first = await ask(a.id)
  const stale = await post(appEdited, `/runs/${a.id}/approve`, { paramsHash: first.paramsHash })
  assert.deepEqual([stale.statusCode, stale.json().error], [409, 'approval_mismatch'])
  const second = await ask(a.id)
  assert.notEqual(second.paramsHash, first.paramsHash, 'у поправленного графа другой отпечаток')
  assert.match(second.reason, /изменился/)
  assert.equal((await post(appEdited, `/runs/${a.id}/approve`, { paramsHash: second.paramsHash })).statusCode, 200)
  assert.equal(await runOne(pool(), await take(), worker(comfy, { catalog: edited })), 'done')
  assert.equal(comfy.prompts.length, 2)

  // 2. Согласие дано, прогон в очереди — и тут граф поправили. Воркер с новым графом по старому согласию не начинает.
  await fresh()
  const b = (await post(app, '/runs', body(['a.png', 'b.png'], 10))).json()
  const asked = await ask(b.id)
  assert.equal((await post(app, `/runs/${b.id}/approve`, { paramsHash: asked.paramsHash })).statusCode, 200)
  assert.equal(await runOne(pool(), await take(), worker(comfy, { catalog: edited })), 'waiting')
  assert.equal(comfy.prompts.length, 2, 'на карту ничего не ушло')
  const d = await detail(b.id)
  assert.equal(d.run.status, 'waiting_approval')
  assert.equal(d.run.spentCredits, 0)
  const renewed = await ask(b.id)
  assert.notEqual(renewed.paramsHash, asked.paramsHash)
  assert.match(renewed.reason, /изменился после согласия/)
  assert.equal(d.events.filter((e) => e.type === 'approval.used').length, 0, 'старое согласие не потрачено')
  assert.equal((await post(appEdited, `/runs/${b.id}/approve`, { paramsHash: asked.paramsHash })).statusCode, 409, 'старый отпечаток больше не подходит')
  assert.equal((await post(appEdited, `/runs/${b.id}/approve`, { paramsHash: renewed.paramsHash })).statusCode, 200)
  assert.equal(await runOne(pool(), await take(), worker(comfy, { catalog: edited })), 'done')
  assert.equal((await detail(b.id)).run.status, 'succeeded')
  assert.equal(comfy.prompts.length, 4)
})

test('согласие со сроком: просроченное не подходит; подорожавший запуск — тоже', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun()
  t.after(() => comfy.close())

  const hasty = buildApp({ config: loadConfig({ ...env, APPROVAL_TTL_S: '0' }), catalog, pool: pool() }) // согласие живёт ноль секунд
  const a = (await post(app, '/runs', body(['a.png', 'b.png'], 10))).json()
  assert.equal((await post(hasty, `/runs/${a.id}/approve`, { paramsHash: (await ask(a.id)).paramsHash })).statusCode, 200)
  await sleep(20)
  assert.equal(await runOne(pool(), await take(), worker(comfy)), 'waiting')
  assert.match((await ask(a.id)).reason, /просрочено/)
  assert.equal((await detail(a.id)).run.status, 'waiting_approval')
  assert.equal(comfy.prompts.length, 0)

  // Согласие было «до 16 секунд». Пока прогон стоял в очереди, история показала, что шаг идёт 20 с, — нужно уже 40.
  await fresh()
  const b = (await post(app, '/runs', body(['a.png', 'b.png'], 10))).json()
  const q = await ask(b.id)
  assert.equal(q.credits, 16)
  assert.equal((await post(app, `/runs/${b.id}/approve`, { paramsHash: q.paramsHash })).statusCode, 200)
  const old = await createRun(pool(), catalog.items.get('upscale')!.pipeline, body(['a.png', 'a.png', 'a.png']), 600)
  await pool().query("UPDATE runs SET status = 'succeeded' WHERE id = $1", [old.id])
  await pool().query("UPDATE steps SET status = 'succeeded', result = $2 WHERE run_id = $1", [old.id, JSON.stringify({ gpuSeconds: 20, est: { units: 1e-6, key: MODEL } })])
  assert.equal(await runOne(pool(), await take(), worker(comfy)), 'waiting')
  const dearer = await ask(b.id)
  assert.match(dearer.reason, /цена выросла: согласие было до 16 с карты, сейчас нужно 40/)
  assert.equal(dearer.credits, 40)
  assert.equal(dearer.paramsHash, q.paramsHash, 'запуск тот же — изменилась только цена')
  assert.equal(comfy.prompts.length, 0)
})

test('бронь не прошла посреди прогона: он ждёт согласия, на карту ничего не уходит; после согласия продолжает с того же шага', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun()
  t.after(() => comfy.close())
  comfy.flags.gpuMs = 9500 // оценка шага — 8 с, а карта считает 9,5: по факту 10 кредитов за шаг
  const run = (await post(app, '/runs', body(['a.png', 'b.png', 'c.png'], 25))).json()
  assert.equal(run.status, 'queued', 'оценка 24 при лимите 25 — согласие не нужно')

  assert.equal(await runOne(pool(), await take(), worker(comfy)), 'waiting')
  let d = await detail(run.id)
  assert.equal(d.run.status, 'waiting_approval')
  assert.deepEqual(d.steps.map((s) => s.status), ['succeeded', 'succeeded', 'pending'])
  assert.equal(comfy.prompts.length, 2, 'третий шаг на карту не ставился')
  const q = await ask(run.id)
  // Списано 20, третьему шагу нужно ещё 8: 28 при лимите 25.
  assert.deepEqual([q.spent, q.credits, q.budget, q.reason], [20, 28, 25, 'бюджет кончился посреди прогона'])
  assert.equal(await claim(pool(), 'w', 30, { exclusive: true }), null)

  assert.equal((await post(app, `/runs/${run.id}/approve`, { paramsHash: q.paramsHash })).statusCode, 200)
  assert.equal(await runOne(pool(), await take(), worker(comfy)), 'done')
  d = await detail(run.id)
  assert.equal(d.run.status, 'succeeded')
  assert.equal(comfy.prompts.length, 3, 'готовые шаги заново не считались')
  assert.deepEqual([d.run.budgetCredits, d.run.spentCredits], [28, 30], 'перерасход — не больше одного шага: бронь была 8, факт 10')
  assert.deepEqual((await types(run.id)).filter((x) => x.startsWith('approval.') || x === 'run.waiting_approval' || x === 'run.approved'), ['run.waiting_approval', 'approval.granted', 'run.approved', 'approval.used'])
})

test('срок шага: задача считается дольше отведённого — её гасят по номеру, шаг failed, отработанное списано', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun({ ms: 5000 }) // «оценка шесть, карта считала сорок»
  t.after(() => comfy.close())
  const run = await createRun(pool(), catalog.items.get('upscale')!.pipeline, body(['a.png']), 600)
  const w = worker(comfy, { env: { STEP_DEADLINE_FACTOR: '0', STEP_DEADLINE_BLIND_S: '0.15' } }) // срок 150 мс
  const started = Date.now()
  assert.equal(await runOne(pool(), await take(), w), 'done')
  assert.ok(Date.now() - started < 3000, 'не ждали все пять секунд')
  const d = await detail(run.id)
  assert.equal(d.run.status, 'failed')
  assert.equal(d.steps[0]!.status, 'failed')
  assert.match(d.steps[0]!.error!, /срок шага вышел: карта считала дольше 0 с при оценке 8 с/)
  assert.equal(comfy.cancels.length, 1, 'задача погашена своим номером')
  assert.deepEqual(comfy.forbidden, [])
  assert.equal(comfy.state(d.steps[0]!.providerJobId!), 'stopped')
  assert.equal(d.run.spentCredits, 1, 'бронь 8 снята, списана доля секунды работы карты — вверх до кредита')
})

test('срок шага не идёт, пока наша задача ждёт за чужой; сам срок: по истории узкий, вслепую широкий', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const comfy = await fakeComfyRun({ ms: 30 })
  t.after(() => comfy.close())
  comfy.foreign(450) // карта занята чужой задачей втрое дольше срока
  const run = await createRun(pool(), catalog.items.get('upscale')!.pipeline, body(['a.png']), 600)
  assert.equal(await runOne(pool(), await take(), worker(comfy, { env: { STEP_DEADLINE_FACTOR: '0', STEP_DEADLINE_BLIND_S: '0.15' } })), 'done')
  assert.equal((await detail(run.id)).run.status, 'succeeded')
  assert.deepEqual(comfy.cancels, [])

  const c = loadConfig(env).stepDeadline
  assert.equal(stepLimitMs(6, true, c), 606_000, 'оценка по истории 6 с: шесть секунд плюс десять минут')
  assert.equal(stepLimitMs(900, true, c), 3_600_000, 'долгий шаг: в четыре раза дольше оценки')
  assert.equal(stepLimitMs(8, false, c), 21_600_000, 'истории нет: шесть часов')
})

test('отпечаток из /quote зависит от графа и совпадает с отпечатком в вопросе; ждущий согласия прогон останавливается сразу', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await fresh()
  const appEdited = buildApp({ config: loadConfig(env), catalog: edited, pool: pool() })
  const req = body(['a.png', 'b.png'], 10)
  const h = async (a: ReturnType<typeof buildApp>) => (await post(a, '/quote', req)).json().paramsHash
  assert.equal(await h(app), await h(app))
  assert.notEqual(await h(app), await h(appEdited))
  const run = (await post(app, '/runs', req)).json()
  assert.equal((await ask(run.id)).paramsHash, await h(app), 'человека спрашивают про тот же отпечаток, что показала оценка')
  const stop = await post(app, `/runs/${run.id}/cancel`)
  assert.deepEqual([stop.statusCode, stop.json().status], [200, 'cancelled'])
  assert.equal((await post(app, `/runs/${run.id}/approve`, { paramsHash: await h(app) })).json().error, 'not_waiting')
})
