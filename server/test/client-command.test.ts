// Шаг 9д: команда от клиента (docs/steps/09d-client-command.md, docs/contract.md «Команда от клиента»).
// Клиент просит «выполни эту программу, когда карта свободна». Здесь держится: что можно просить (профиль), откуда
// (только этот ПК), что получает программа, чем кончается прогон — и что ожидание общего замка карты не стоит ни кредита.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, stat, symlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'
import { workerLoop } from '../src/worker.ts'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { claim, peekNext, release } from '../src/lease.ts'
import { executeRun } from '../src/execute.ts'
import { commandReadiness, publish, readLoad } from '../src/executor.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { createRun, getRun, requestCancel } from '../src/runs.ts'
import { COMMAND_ID, CommandsError, validateProfiles } from '../src/profiles.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { repoPipelines } from './helpers.ts'
import { attemptDir, sameBoot } from '../src/command.ts'
import type { Run } from '../../shared/types.ts'

const FAKE = new URL('./fixtures/client-command.ts', import.meta.url).pathname
const WORKER = new URL('../src/worker-main.ts', import.meta.url).pathname
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let db: TestDb | null = null
let dir: string // всё временное теста
let work: string // разрешённая рабочая папка
let vars: Record<string, string>
const children = new Set<ChildProcess>()

before(async () => {
  db = await testDb()
  dir = await mkdtemp(join(tmpdir(), 'sepia-client-'))
  work = join(dir, 'work')
  await mkdir(join(dir, 'pipelines'), { recursive: true })
  await mkdir(work)
  await mkdir(join(dir, 'чужая'))
  await symlink(join(dir, 'чужая'), join(work, 'ссылка-наружу'))
  await writeFile(join(dir, 'commands.json'), JSON.stringify([
    { id: 'test', label: 'Тест', programs: [process.execPath], cwd: [work], env: ['TOOL_*', 'CUDA_VISIBLE_DEVICES'], maxSeconds: 60, maxVramGb: 8, maxCredits: 100 },
  ]))
  await writeFile(join(dir, 'gpu.env'), 'GPU_DUTY=100\n') // без отдыха: он — в своём тесте ниже
  vars = {
    DATA_DIR: join(dir, 'data'), PIPELINES_DIR: join(dir, 'pipelines'), MINE_PIPELINES_DIR: join(dir, 'нет'), SEPIA_ROOTS: join(dir, 'нет.json'),
    SEPIA_COMMANDS: join(dir, 'commands.json'), GPU_LOCK_FILE: join(dir, 'gpu.lock'), GPU_COOLDOWN_FILE: join(dir, 'gpu.cooldown'), GPU_DUTY_FILE: join(dir, 'gpu.env'), NVIDIA_SMI: join(dir, 'нет-smi'),
    COMFY_URL: 'http://127.0.0.1:9', COMFY_POLL_MS: '10',
    EXECUTOR_NAME: `клиент-${process.pid}`, CANCEL_TIMEOUT_S: '1',
  }
})
after(async () => {
  for (const c of children) c.kill('SIGKILL')
  await db?.drop()
})

const makeApp = async (extra: Record<string, string> = {}) => {
  const config = loadConfig({ ...vars, ...extra })
  return buildApp({ config, catalog: await loadPipelines(config.pipelinesDir), pool: db!.pool })
}
const deps = async (extra: Record<string, string> = {}) => {
  const config = loadConfig({ ...vars, ...extra })
  return { pool: db!.pool, config, catalog: await loadPipelines(config.pipelinesDir), comfy: new ComfyClient('http://127.0.0.1:9', 10) }
}
/** Папка подделки для одного прогона и тело запроса. */
async function job(args: string[] = [], over: Record<string, unknown> = {}) {
  const at = await mkdtemp(join(work, 'j-'))
  return { at, body: { profile: 'test', argv: [process.execPath, FAKE, '--dir', at, ...args], cwd: at, ...over } }
}
type Headers = Record<string, string>
const post = async (body: unknown, headers: Headers = {}, extra: Record<string, string> = {}, remoteAddress = '127.0.0.1') =>
  (await makeApp(extra)).inject({ method: 'POST', url: '/api/commands', payload: body as object, headers, remoteAddress })
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const queued = async (body: unknown): Promise<Run> => { const r = await post(body); assert.equal(r.statusCode, 201, r.body); return r.json() as Run }
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
const seen = (at: string, n = 1) => JSON.parse(readFileSync(join(at, `seen-${n}.json`), 'utf8')) as { args: string[]; cwd: string; env: Record<string, string>; at: number }
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const pids = (at: string) => existsSync(join(at, 'pids.txt')) ? readFileSync(join(at, 'pids.txt'), 'utf8').trim().split('\n').map(Number) : []
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 15_000) {
  for (const end = Date.now() + ms; !(await ok()); await sleep(20)) if (Date.now() > end) assert.fail(`не дождались: ${what}`)
}
const types = async (id: string) => (await getRun(db!.pool, id))!.events.map((e) => e.type)
/** Чужая программа держит общий замок — как ручная сессия мимо очереди. */
async function holdLock(): Promise<() => Promise<void>> {
  const c = spawn('flock', [vars.GPU_LOCK_FILE!, 'sh', '-c', 'echo взят; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  children.add(c)
  await new Promise<void>((r) => c.stdout!.once('data', () => r()))
  return async () => { const gone = new Promise((r) => c.once('exit', r)); process.kill(-c.pid!, 'SIGKILL'); await gone; children.delete(c) }
}

// ——— профили ———

test('профили: слишком широкое и опасное — ошибка настройки, а не тихий пропуск', () => {
  const ok = { id: 'a', programs: ['/usr/bin/true'], cwd: ['/srv/x'], maxSeconds: 10 }
  assert.deepEqual(validateProfiles([ok])[0], { id: 'a', label: 'a', programs: ['/usr/bin/true'], cwd: ['/srv/x'], env: [], maxSeconds: 10, maxVramGb: 0, maxCredits: 10 })
  for (const [why, bad] of [
    ['папка программ — корень диска', { programs: ['/'] }], ['папка программ — дом', { programs: ['~/'] }],
    ['программа не абсолютная', { programs: ['python3'] }], ['cwd — корень', { cwd: ['/'] }], ['cwd — дом', { cwd: [homedir()] }],
    ['все переменные', { env: ['*'] }], ['подмена библиотек', { env: ['LD_PRELOAD'] }], ['начало имени накрывает LD_', { env: ['L*'] }],
    ['подмена PATH', { env: ['PATH'] }], ['свои метки', { env: ['SEPIA_*'] }],
    ['лишнее поле', { shell: true }], ['срок не число', { maxSeconds: 0 }],
  ] as const) assert.throws(() => validateProfiles([{ ...ok, ...bad }]), CommandsError, why)
  assert.throws(() => validateProfiles([ok, ok]), /дважды/)
})

// ——— постановка ———

test('без профилей команды выключены: 403 commands_off, а GET /commands говорит почему', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const off = { SEPIA_COMMANDS: join(dir, 'нет-профилей.json') }
  const { body } = await job()
  const r = await post(body, {}, off)
  assert.equal(r.statusCode, 403)
  assert.equal(r.json().error, 'commands_off')
  const g = (await (await makeApp(off)).inject('/api/commands')).json()
  assert.equal(g.ready, false)
  assert.match(g.reason, /профил/)
})

test('только программы этого ПК: чужой адрес, прокси и браузер — 403 local_only; прогон не создан', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { body } = await job()
  const count = async () => (await db!.pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n
  const n = await count()
  const codes = [
    await post(body, {}, {}, '100.64.0.7'),
    await post(body, { 'x-forwarded-for': '100.64.0.7' }), await post(body, { forwarded: 'for=1.2.3.4' }), await post(body, { 'tailscale-user-login': 'x' }),
    await post(body, { origin: 'http://localhost:5180' }), await post(body, { 'sec-fetch-site': 'same-origin' }),
  ].map((r) => `${r.statusCode} ${r.json().error}`)
  assert.deepEqual(codes, Array(6).fill('403 local_only'))
  assert.equal((await (await makeApp()).inject({ url: '/api/commands', remoteAddress: '100.64.0.7' })).statusCode, 403)
  assert.equal(await count(), n)
})

test('профиль: чужая программа, папка, переменная и предел — 403; кривое тело — 400', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { at, body } = await job()
  const code = async (over: Record<string, unknown>) => { const r = await post({ ...body, ...over }); return `${r.statusCode} ${r.json().error}` }
  const no = '403 command_not_allowed'
  assert.equal(await code({ profile: 'нет' }), no)
  assert.equal(await code({ argv: ['/usr/bin/env', 'true'] }), no)
  assert.equal(await code({ argv: [join(process.execPath, '..', '..', 'bin', '..', 'bin', 'node')] }), '201 null', 'join сам свернул «..» — это та же программа')
  assert.equal(await code({ argv: [`${process.execPath}/../../bin/env`] }), no, '«..» в пути не сворачиваем')
  assert.equal(await code({ cwd: join(dir, 'чужая') }), no)
  assert.equal(await code({ cwd: join(work, 'ссылка-наружу') }), no, 'ссылка наружу раскрыта до проверки')
  assert.equal(await code({ cwd: join(work, 'нет-такой') }), no)
  assert.equal(await code({ env: { LD_PRELOAD: '/x.so' } }), no)
  assert.equal(await code({ env: { TOOLBOX: '1' } }), no)
  assert.equal(await code({ timeoutSeconds: 61 }), no)
  assert.equal(await code({ vramGb: 9 }), no)
  assert.equal(await code({ budgetCredits: 101 }), no)
  const bad = '400 bad_params'
  assert.equal(await code({ argv: [] }), bad)
  assert.equal(await code({ argv: 'node x.js' }), bad)
  assert.equal(await code({ argv: ['node'] }), bad, 'программа — абсолютным путём')
  assert.equal(await code({ argv: [process.execPath, 'а\0б'] }), bad)
  assert.equal(await code({ shell: true }), bad)
  assert.equal(await code({ timeoutSeconds: 10, estSeconds: 11 }), bad)
  assert.equal(await code({ cwd: at.slice(1) }), bad)
  await clearLive()
})

test('поле command в обычном POST /runs не превращает прогон в команду', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { body } = await job()
  const r = await (await makeApp()).inject({ method: 'POST', url: '/api/runs', payload: { pipelineId: COMMAND_ID, command: body } })
  assert.equal(r.statusCode, 404)
})

test('ключ постановки: восемь одинаковых запросов — один прогон; другое тело — 422', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { body } = await job()
  const h = { 'idempotency-key': randomUUID() }
  const all = await Promise.all(Array.from({ length: 8 }, () => post(body, h)))
  assert.deepEqual(all.map((r) => r.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 201])
  assert.equal(new Set(all.map((r) => r.json().id)).size, 1)
  assert.equal((await post({ ...body, label: 'другая' }, h)).statusCode, 422)
  await clearLive()
})

test('оценка выше лимита — ждёт согласия человека; согласие на этот отпечаток проходит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { body } = await job([], { estSeconds: 50, budgetCredits: 10 })
  const run = await queued(body)
  assert.equal(run.status, 'waiting_approval')
  const ask = (await getRun(db.pool, run.id))!.events.find((e) => e.type === 'run.waiting_approval')!.payload
  assert.equal(ask.credits, 50)
  const yes = await (await makeApp()).inject({ method: 'POST', url: `/api/runs/${run.id}/approve`, payload: { paramsHash: ask.paramsHash } })
  assert.equal(yes.statusCode, 200, yes.body)
  await executeRun(await deps(), await take(), () => true)
  assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'succeeded')
})

// ——— выполнение ———

test('программа получает argv слово в слово, свою папку и только разрешённое окружение; итог и журнал видны', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  process.env.TOOL_FROM_WORKER = 'не должно дойти'
  const tricky = ['{out}', '{param:x}', '$HOME', '; touch взлом', '*', '']
  const { at, body } = await job(tricky, { env: { TOOL_A: 'б в' }, label: 'проба' })
  const run = await queued(body)
  assert.deepEqual(run.command, { profile: 'test', label: 'проба', argv: body.argv, cwd: at, env: ['TOOL_A'], timeoutSeconds: 60, vramGb: 0 })
  await executeRun(await deps(), await take(), () => true)
  const s = seen(at)
  assert.deepEqual(s.args.slice(2), tricky)
  assert.equal(s.cwd, at)
  assert.equal(s.env.TOOL_A, 'б в')
  assert.equal(s.env.PATH, process.env.PATH)
  assert.equal(s.env.TOOL_FROM_WORKER, undefined, 'окружение воркера не наследуется')
  assert.equal(s.env.SEPIA_RUN_ID, run.id)
  assert.equal(s.env.SEPIA_ATTEMPT, '1')
  assert.equal(s.env.SEPIA_GPU_LOCK, vars.GPU_LOCK_FILE)
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.steps[0]!.status, 'succeeded')
  assert.equal(d.steps[0]!.result, null)
  assert.deepEqual({ ...d.steps[0]!.exit!, seconds: 0 }, { code: 0, signal: null, seconds: 0, attempt: 1 })
  assert.equal(d.run.spentCredits, 1)
  assert.deepEqual(await readdir(join(vars.DATA_DIR!, 'outputs')).catch(() => []), [], 'в папку результатов команда ничего не кладёт')
  assert.ok(d.events.some((e) => e.type === 'step.started'))
  // Журнал: двумя кусками, без потерь и без разрезанных букв.
  const app = await makeApp()
  const log = async (q = '') => (await app.inject(`/api/runs/${run.id}/steps/1/log${q}`)).json() as { attempt: number; from: number; next: number; size: number; done: boolean; text: string }
  const whole = await log()
  assert.match(whole.text, /попытка 1: пошла\n/)
  assert.match(whole.text, /строка в stderr/)
  assert.equal(whole.done, true)
  assert.equal(whole.next, whole.size)
  const tail = await log(`?attempt=1&from=${Buffer.byteLength('попытка 1')}`)
  assert.equal(`попытка 1${tail.text}`, whole.text)
  assert.equal((await log('?attempt=7&from=5')).from, 0, 'другая попытка — с начала')
  assert.equal((await app.inject({ url: `/api/runs/${run.id}/steps/1/log`, remoteAddress: '100.64.0.7' })).statusCode, 403)
})

test('журнал: буква на границе куска не режется, кусок не больше 64 КБ', async () => {
  const { readLogChunk } = await import('../src/command.ts')
  const at = await mkdtemp(join(dir, 'log-'))
  const text = `я${'ю'.repeat(50_000)}!`.replace(/^я/, 'a') // нечётный сдвиг: граница 65536 попадает внутрь буквы
  writeFileSync(join(at, 'log.txt'), text)
  let got = ''
  for (let from = 0; ;) {
    const c = (await readLogChunk(at, from))!
    assert.ok(Buffer.byteLength(c.text) <= 65536)
    got += c.text
    if (c.next === c.size) break
    from = c.next
  }
  assert.equal(got, text)
})

test('код выхода не 0 — failed, код виден клиенту', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { body } = await job(['--code', '7'])
  const run = await queued(body)
  await assert.rejects(executeRun(await deps(), await take(), () => true), /упало шагов/)
  const s = (await getRun(db.pool, run.id))!.steps[0]!
  assert.equal(s.failure, 'execution_error')
  assert.equal(s.exit?.code, 7)
  assert.match(s.error!, /кодом 7/)
})

test('профиль сузили, пока прогон ждал: воркер проверяет сам и программу не запускает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { at, body } = await job()
  const run = await queued(body)
  const d = await deps()
  d.config.commands = [{ ...d.config.commands[0]!, programs: ['/usr/bin/true'] }]
  await assert.rejects(executeRun(d, await take(), () => true), /упало шагов/)
  assert.deepEqual(pids(at), [])
  assert.match((await getRun(db.pool, run.id))!.steps[0]!.error!, /профил/)
})

// ——— общий замок карты ———

test('замок занят: программа ждёт, ожидание не входит ни в срок, ни в цену', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const free = await holdLock()
  const { at, body } = await job(['--ms', '300'], { timeoutSeconds: 2 })
  const run = await queued(body)
  const going = executeRun(await deps(), await take(), () => true)
  await until('событие ожидания замка', async () => (await types(run.id)).includes('step.waiting_lock'))
  await sleep(2500) // дольше срока программы
  assert.deepEqual(pids(at), [], 'пока замок чужой, программы нет')
  await free()
  await going
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.steps[0]!.status, 'succeeded')
  assert.equal(d.run.spentCredits, 1, 'ожидание бесплатно')
  const order = d.events.map((e) => e.type).filter((x) => /^step\./.test(x))
  assert.deepEqual(order, ['step.submitted', 'step.waiting_lock', 'step.started', 'step.succeeded'])
})

test('пока программа идёт, замок держим мы; после — он свободен', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const locked = () => new Promise<boolean>((r) => spawn('flock', ['-n', vars.GPU_LOCK_FILE!, 'true']).once('exit', (c) => r(c !== 0)))
  const { at, body } = await job(['--ms', '700'])
  await queued(body)
  const going = executeRun(await deps(), await take(), () => true)
  await until('программа пошла', () => pids(at).length > 0)
  assert.equal(await locked(), true)
  await going
  await until('замок отпущен', async () => !(await locked()), 2000)
})

test('«Стоп», пока ждём замок: cancelled сразу, списано 0, программа не запускалась', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const free = await holdLock()
  try {
    const { at, body } = await job()
    const run = await queued(body)
    let stop = false
    const going = executeRun({ ...(await deps()), stop: () => stop }, await take(), () => true)
    await until('ожидание замка', async () => (await types(run.id)).includes('step.waiting_lock'))
    stop = true
    await assert.rejects(going, (e: Error) => e.constructor.name === 'RunCancelled')
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'cancelled')
    assert.equal(d.run.spentCredits, 0)
    assert.deepEqual(pids(at), [])
  } finally { await free() }
})

test('пауза «Играю», пока ждём замок: прогон отпущен, а не стартует посреди игры; потом доводится', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const free = await holdLock()
  const { at, body } = await job()
  const run = await queued(body)
  let pause: string | null = null
  const lease = await take()
  const going = executeRun({ ...(await deps()), pause: async () => pause }, lease, () => true)
  await until('ожидание замка', async () => (await types(run.id)).includes('step.waiting_lock'))
  pause = 'пауза до 03:00'
  await assert.rejects(going, /пауза до 03:00/)
  await release(db.pool, lease, pause)
  await free()
  assert.deepEqual(pids(at), [])
  await executeRun(await deps(), await take(), () => true)
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.steps[0]!.status, 'succeeded')
  assert.equal(d.run.spentCredits, 1)
})

// ——— регулятор карты ———

test('после программы карта отдыхает: следующая ждёт под замком, пауза — отдельным числом, в цену не входит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=40\n') // отдых в полтора раза дольше работы
  try {
    const a = await job(['--ms', '900'])
    const first = await queued(a.body)
    await executeRun(await deps(), await take(), () => true)
    await clearLive() // аренду первого снимает воркер, здесь его нет
    const b = await job()
    const second = await queued(b.body)
    await executeRun(await deps(), await take(), () => true)
    const one = (await getRun(db.pool, first.id))!
    const two = (await getRun(db.pool, second.id))!
    assert.equal(one.run.pauseSeconds, 0)
    assert.ok(seen(b.at).at - (seen(a.at).at + 900) > 1000, 'вторая началась после отдыха')
    assert.ok(two.run.pauseSeconds > 0.8, `пауза записана: ${two.run.pauseSeconds}`)
    assert.equal(two.run.spentCredits, 1, 'пауза бесплатна')
    assert.deepEqual(two.events.map((e) => e.type).filter((x) => /^step\./.test(x)), ['step.submitted', 'step.cooling', 'step.cooled', 'step.started', 'step.succeeded'])
  } finally { await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=100\n') ; await writeFile(vars.GPU_COOLDOWN_FILE!, '0') }
})

test('граф ComfyUI соблюдает то же правило: ждёт общий отдых до отправки и оставляет свой после', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 5 })
  await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=50\n')
  try {
    const catalog = await loadPipelines(repoPipelines)
    const config = loadConfig({ ...vars, COMFY_URL: comfy.url })
    await mkdir(join(vars.DATA_DIR!, 'uploads'), { recursive: true })
    await writeFile(join(vars.DATA_DIR!, 'uploads', 'a.png'), PNG)
    const until = Date.now() + 700
    await writeFile(vars.GPU_COOLDOWN_FILE!, String(until / 1000))
    const run = await createRun(db.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    await executeRun({ pool: db.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10) }, await take(), () => true)
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.ok(d.run.pauseSeconds > 0.3, `пауза: ${d.run.pauseSeconds}`)
    assert.ok(Date.parse(d.events.find((e) => e.type === 'step.submitted')!.createdAt) >= until - 50, 'граф отправлен после отдыха')
    if (d.steps[0]!.result!.gpuSeconds > 0) assert.ok(Number(readFileSync(vars.GPU_COOLDOWN_FILE!, 'utf8')) * 1000 > until, 'свой отдых записан')
  } finally { await comfy.close(); await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=100\n'); await writeFile(vars.GPU_COOLDOWN_FILE!, '0') }
})

test('граф ComfyUI берёт тот же замок: ждёт чужого, держит, пока считает, отпускает; «Играю» во время ожидания — отпускает прогон', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 600 })
  const locked = () => new Promise<boolean>((r) => spawn('flock', ['-n', vars.GPU_LOCK_FILE!, 'true']).once('exit', (c) => r(c !== 0)))
  try {
    const catalog = await loadPipelines(repoPipelines)
    const config = loadConfig({ ...vars, COMFY_URL: comfy.url })
    await mkdir(join(vars.DATA_DIR!, 'uploads'), { recursive: true })
    await writeFile(join(vars.DATA_DIR!, 'uploads', 'a.png'), PNG)
    const run = await createRun(db.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    const free = await holdLock()
    const d = { pool: db.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10) }
    const lease = await take()
    const t0 = Date.now()
    await assert.rejects(executeRun({ ...d, pause: async () => (Date.now() - t0 > 300 ? 'пауза до 03:00' : null) }, lease, () => true), /пауза до 03:00/)
    assert.ok(!(await types(run.id)).includes('step.submitted'), 'пока замок чужой, граф не отправлен')
    assert.ok((await types(run.id)).includes('step.waiting_lock'))
    const going = executeRun(d, lease, () => true)
    await sleep(300)
    await free()
    await until('граф отправлен', async () => (await types(run.id)).includes('step.submitted'))
    assert.equal(await locked(), true, 'пока граф считается, замок наш')
    await going
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'succeeded')
    assert.equal(await locked(), false, 'после шага замок свободен')
  } finally { await comfy.close() }
})

test('оценка времени — с отдыхом карты: wallSeconds = секунды карты × 100/DUTY; цена от регулятора не зависит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const app = await buildApp({ config: loadConfig(vars), catalog: await loadPipelines(repoPipelines), pool: db.pool })
  const ask = async () => (await app.inject({ method: 'POST', url: '/api/quote', payload: { pipelineId: 'upscale', params: {}, items: ['a.png'] } })).json() as { seconds: number; credits: number; wallSeconds: number }
  try {
    const full = await ask()
    assert.equal(full.wallSeconds, full.seconds)
    await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=50\n')
    const half = await ask()
    assert.deepEqual([half.credits, half.wallSeconds], [full.credits, full.seconds * 2])
  } finally { await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=100\n'); await app.close() }
})

test('ComfyUI спит, пауза воркера уже выросла — новая команда её прерывает, а не ждёт до 15 с', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const stop = new AbortController()
  let tookAt = 0
  const loop = workerLoop(db.pool, {
    owner: 'w-wake', leaseSeconds: 30, idleMs: 50, stop: stop.signal,
    ready: async (next) => next?.pipelineId === 'command',
    work: async () => { tookAt = Date.now() },
  })
  await sleep(1700) // паузы 50, 100, … 800 позади, идёт 1600
  const at = Date.now()
  await queued((await job()).body)
  await until('команда взята', () => tookAt > 0)
  stop.abort()
  await loop
  assert.ok(tookAt - at < 500, `ждали ${tookAt - at} мс`)
})

// ——— падения ———

function worker(name: string) {
  const child = spawn(process.execPath, [WORKER], { env: { ...process.env, ...vars, DATABASE_URL: db!.url, WORKER_NAME: name, LEASE_SECONDS: '2' }, stdio: ['ignore', 'pipe', 'pipe'] })
  children.add(child)
  let log = ''
  child.stdout!.on('data', (b) => { log += b }); child.stderr!.on('data', (b) => { log += b })
  return { child, log: () => log, exit: (sig: NodeJS.Signals) => new Promise<void>((r) => { child.once('exit', () => { children.delete(child); r() }); child.kill(sig) }) }
}

test('kill -9 воркера посреди счёта: сирот нет, замок отпущен, следующий воркер доводит — один законченный запуск, списаны обе попытки', { timeout: 60_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const app = await makeApp()
  const info = async () => (await app.inject('/api/commands')).json() as { ready: boolean; worker: boolean }
  assert.equal((await info()).worker, false)
  const { at, body } = await job(['--ms', '1500', '--child'])
  const run = await queued(body)
  const a = worker('жертва')
  await until(`программа с внуком пошла`, () => pids(at).length === 2)
  assert.deepEqual(await info().then((x) => [x.ready, x.worker]), [true, true])
  await sleep(300)
  await a.exit('SIGKILL')
  const first = pids(at)
  await until('сироты погасли', () => !first.some(alive), 5000)
  // воркера сервер узнаёт по соединению с базой, а Postgres убирает соединение убитого процесса не мгновенно
  await until('воркера нет — очередь не готова', async () => !(await info()).ready, 5000)
  const b = worker('второй')
  await until(`прогон готов\n${b.log()}`, async () => (await getRun(db!.pool, run.id))!.run.status === 'succeeded', 30_000)
  await b.exit('SIGTERM')
  const d = (await getRun(db.pool, run.id))!
  assert.equal(d.steps[0]!.exit!.attempt, 2)
  assert.ok(d.run.spentCredits >= 3, `обе попытки списаны: ${d.run.spentCredits}`)
  assert.ok(seen(at, 2).at > seen(at, 1).at)
  assert.equal(pids(at).some(alive), false)
})

test('сторожа убили отдельно от воркера — программа без присмотра не остаётся', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { at, body } = await job(['--ms', '30000', '--child'])
  const run = await queued(body)
  const going = executeRun(await deps(), await take(), () => true).catch(() => {})
  await until('пошла', () => pids(at).length === 2)
  process.kill(Number(readFileSync(join(attemptDir(vars.DATA_DIR!, run.id, 1, 1), 'pid'), 'utf8')), 'SIGKILL')
  await going
  await until('группа погашена', () => !pids(at).some(alive), 3000)
  assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'failed')
})

test('ПК перезагрузился: номер процесса из прошлой загрузки может быть чужим — не ждём его и не гасим', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!existsSync('/proc/sys/kernel/random/boot_id')) return t.skip('нет /proc')
  await clearLive()
  const { body } = await job()
  const run = await queued(body)
  const foreign = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  children.add(foreign)
  const old = attemptDir(vars.DATA_DIR!, run.id, 1, 1)
  await mkdir(old, { recursive: true })
  await writeFile(join(old, 'pid'), String(foreign.pid))
  await writeFile(join(old, 'boot'), 'прошлая-загрузка')
  assert.equal(sameBoot(old), false)
  await db.pool.query("UPDATE steps SET status = 'submitted', submissions = 1, provider_job_id = $2 WHERE run_id = $1 AND seq = 1", [run.id, `cmd:${run.id}:1:1`])
  const t0 = Date.now()
  await executeRun(await deps(), await take(), () => true)
  assert.ok(Date.now() - t0 < 3000, 'чужую группу не ждали')
  assert.equal(alive(foreign.pid!), true, 'чужой процесс цел')
  assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'succeeded')
  foreign.kill('SIGKILL')
})

test('воркера не было долго, номер процесса достался чужой программе в ту же загрузку — не ждём её и не гасим', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!existsSync('/proc/sys/kernel/random/boot_id')) return t.skip('нет /proc')
  await clearLive()
  const { body } = await job()
  const run = await queued(body)
  const foreign = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
  children.add(foreign)
  const old = attemptDir(vars.DATA_DIR!, run.id, 1, 1)
  await mkdir(old, { recursive: true })
  await writeFile(join(old, 'pid'), String(foreign.pid))
  await writeFile(join(old, 'boot'), readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim())
  await writeFile(join(old, 'done.json'), JSON.stringify({ code: null, signal: null, seconds: 1, abandoned: true }))
  await db.pool.query("UPDATE steps SET status = 'submitted', submissions = 1, provider_job_id = $2 WHERE run_id = $1 AND seq = 1", [run.id, `cmd:${run.id}:1:1`])
  const t0 = Date.now()
  await executeRun(await deps(), await take(), () => true)
  assert.equal(alive(foreign.pid!) && foreign.signalCode === null, true, 'чужой процесс цел')
  assert.ok(Date.now() - t0 < 3000, 'чужую группу не ждали')
  assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'succeeded')
  foreign.kill('SIGKILL')
})

// ——— память карты и gate ———

test('vramGb запроса: gate видит в голове команду, воркер ждёт память с причиной, а чужой ComfyUI не мешает маленькой', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { body } = await job([], { vramGb: 8 })
  const run = await queued(body)
  assert.deepEqual((await readLoad(db.pool, [COMMAND_ID])).command, { demand: 1, head: true })
  const next = (await peekNext(db.pool))!
  assert.equal(next.vramGb, 8)
  await publish(db.pool, vars.EXECUTOR_NAME!, { state: 'external', reason: 'запущен руками', since: Date.now(), owned: false, vramUsedMb: 12 * 1024, vramTotalMb: 16 * 1024, queue: [] })
  const wait = await commandReadiness(db.pool, vars.EXECUTOR_NAME!, 15_000, next.vramGb!)
  assert.equal(wait.ok, false)
  assert.match(wait.reason, /нужно 8 ГБ, свободно 4.*его не трогаю/)
  assert.equal((await commandReadiness(db.pool, vars.EXECUTOR_NAME!, 15_000, 3)).ok, true)
  await requestCancel(db.pool, run.id)
})

// ——— ревью 24.12: что нашлось опытом ———

for (const [how, args] of [['«Стоп»', ['--ms', '30000']], ['обычный выход', ['--ms', '200']]] as const) {
  test(`внук в своей группе процессов не остаётся на карте: ${how}`, async (t) => {
    if (!db) return t.skip(SKIP_NO_DB)
    await clearLive()
    const { at, body } = await job([...args, '--away'])
    await queued(body)
    let stop = false
    const going = executeRun({ ...(await deps()), stop: () => stop }, await take(), () => true).catch(() => {})
    await until('пошла', () => pids(at).length === 2)
    if (how === '«Стоп»') stop = true
    await going
    try { await until('внук погашен', () => !pids(at).some(alive), 2000) } finally { for (const p of pids(at)) if (alive(p)) process.kill(p, 'SIGKILL') }
  })
}

test('kill -9 воркера: внук в своей группе тоже гаснет', { timeout: 60_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { at, body } = await job(['--ms', '30000', '--away'])
  await queued(body)
  const a = worker('жертва-2')
  await until('пошла', () => pids(at).length === 2)
  await a.exit('SIGKILL')
  try { await until('внук погашен', () => !pids(at).some(alive), 5000) } finally { for (const p of pids(at)) if (alive(p)) process.kill(p, 'SIGKILL') }
  await clearLive()
})

test('программа не слушает SIGTERM и убита: отдых записан раньше, чем замок достался соседу', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=20\n')
  await writeFile(vars.GPU_COOLDOWN_FILE!, '0')
  try {
    const { at, body } = await job(['--ms', '30000', '--deaf'])
    await queued(body)
    let stop = false
    const going = executeRun({ ...(await deps()), stop: () => stop }, await take(), () => true).catch(() => {})
    await until('пошла', () => pids(at).length === 1)
    const next = spawn('flock', [vars.GPU_LOCK_FILE!, 'cat', vars.GPU_COOLDOWN_FILE!], { stdio: ['ignore', 'pipe', 'ignore'] })
    let saw = ''
    next.stdout!.on('data', (b) => { saw += b })
    const over = new Promise((r) => next.once('close', r))
    await sleep(300)
    stop = true
    await going
    await over
    assert.ok(Number(saw) * 1000 > Date.now(), `сосед под замком увидел отдых «${saw.trim()}»`)
  } finally { await writeFile(vars.GPU_DUTY_FILE!, 'GPU_DUTY=100\n'); await writeFile(vars.GPU_COOLDOWN_FILE!, '0') }
})

test('вывод программы не уходит в сеть с ошибкой шага: он только в журнале, а журнал — этому ПК', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { body } = await job(['--code', '7'])
  const run = await queued(body)
  await assert.rejects(executeRun(await deps(), await take(), () => true))
  const r = await (await makeApp()).inject({ url: `/api/runs/${run.id}`, remoteAddress: '100.64.0.7' })
  assert.equal(r.statusCode, 200)
  assert.match(r.json().steps[0].error, /кодом 7/)
  assert.doesNotMatch(r.body, /строка в stderr/)
})

test('служба воркера: systemd шлёт сигнал только воркеру — иначе перезапуск службы гасил бы идущую программу', () => {
  assert.match(readFileSync(new URL('../../ops/sepia-worker.service', import.meta.url), 'utf8'), /^KillMode=process$/m)
})

for (const [who, status] of [['только воркеру (KillMode=process)', 'succeeded'], ['всей службе (как было)', 'failed']] as const) {
  test(`SIGTERM ${who}: идущая команда — ${status}`, { timeout: 60_000 }, async (t) => {
    if (!db) return t.skip(SKIP_NO_DB)
    await clearLive()
    const { at, body } = await job(['--ms', '1200'])
    const run = await queued(body)
    const a = worker(`служба-${status}`)
    await until('пошла', () => pids(at).length === 1)
    if (status === 'failed') process.kill(pids(at)[0]!, 'SIGTERM')
    await a.exit('SIGTERM')
    assert.equal((await getRun(db.pool, run.id))!.run.status, status)
  })
}

test('нулевой байт в подписи — 400, а не 500 от базы; журнал читает только владелец', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { body } = await job()
  assert.equal((await post({ ...body, label: 'а\0б' })).statusCode, 400)
  const run = await queued(body)
  await executeRun(await deps(), await take(), () => true)
  assert.equal((await stat(join(attemptDir(vars.DATA_DIR!, run.id, 1, 1), 'log.txt'))).mode & 0o077, 0)
})
