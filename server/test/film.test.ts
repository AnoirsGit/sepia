// Шаг 10: «ролик из описания» (docs/steps/10-film.md) — пайплайн-команда, которой видеокарта не нужна.
// Описание пайплайна — настоящее, из репозитория; движок рядом с ним — подделка `fixtures/fake-film.ts` (договор тот же).
// Держится здесь: программа без карты не ждёт её замка и отдыха и ничего с неё не списывает; из запроса приходит только
// JSON-описание, а не путь и не ключ программы; ошибка описания видна человеку; «Стоп» гасит всё дерево процессов.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Client } from '@modelcontextprotocol/client'
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildApp } from '../src/app.ts'
import { run as checkPipelines } from '../src/cli/check-pipelines.ts'
import { attemptDir } from '../src/command.ts'
import { loadConfig } from '../src/config.ts'
import { executeRun } from '../src/execute.ts'
import { dbStore } from '../src/gate-io.ts'
import { journal } from '../src/journal.ts'
import { claim, finish } from '../src/lease.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { getRun, requestCancel } from '../src/runs.ts'
import type { Pipeline, Quote, Run } from '../../shared/types.ts'
import { fakeComfy, repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const FAKE = new URL('./fixtures/fake-film.ts', import.meta.url).pathname
const MCP = new URL('../src/mcp-main.ts', import.meta.url).pathname
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let db: TestDb | null = null
let dir: string
let vars: Record<string, string>
let catalog: Catalog
let app: ReturnType<typeof buildApp>
const children = new Set<ChildProcess>()

const film = (over: Record<string, unknown> = {}) => JSON.stringify({ film: 1, title: 'Проба', scenes: [{ id: 'a', say: ['Одна фраза.'] }], ...over })

before(async () => {
  db = await testDb()
  // Раскладка как в репозитории: pipelines/film рядом с film/ — `{dir}/../../film/src/cli.ts` ведёт в подделку.
  dir = await mkdtemp(join(tmpdir(), 'sepia-film-'))
  await cp(join(repoPipelines, 'film'), join(dir, 'pipelines', 'film'), { recursive: true })
  await mkdir(join(dir, 'film', 'src'), { recursive: true })
  await cp(FAKE, join(dir, 'film', 'src', 'cli.ts'))
  await mkdir(join(dir, 'film', 'examples', 'queue'), { recursive: true })
  await writeFile(join(dir, 'film', 'examples', 'queue', 'film.json'), film({ title: 'Пример' }))
  vars = {
    DATA_DIR: join(dir, 'data'), PIPELINES_DIR: join(dir, 'pipelines'), MINE_PIPELINES_DIR: join(dir, 'нет'), SEPIA_ROOTS: join(dir, 'нет.json'), WEB_DIST: join(dir, 'нет-dist'),
    // Замок и отдых карты включены по-настоящему (свои файлы): тест проверяет, что ролик их не замечает.
    GPU_LOCK_FILE: join(dir, 'gpu.lock'), GPU_COOLDOWN_FILE: join(dir, 'gpu.cooldown'), GPU_DUTY_FILE: join(dir, 'нет-gpu.env'), NVIDIA_SMI: join(dir, 'нет-smi'),
    COMFY_URL: 'http://127.0.0.1:9', COMFY_POLL_MS: '10', EXECUTOR_NAME: `ролик-${process.pid}`, CANCEL_TIMEOUT_S: '1', SEPIA_ALLOWED_HOSTS: '127.0.0.1',
  }
  catalog = await loadPipelines(vars.PIPELINES_DIR!)
  app = buildApp({ config: loadConfig(vars), catalog, pool: db?.pool ?? null, eventsPollMs: 50 })
})
after(async () => {
  for (const c of children) c.kill('SIGKILL')
  app?.server.closeAllConnections()
  await app?.close()
  await db?.drop()
})

const deps = () => ({ pool: db!.pool, config: loadConfig(vars), catalog, comfy: new ComfyClient('http://127.0.0.1:9', 10) })
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const post = (url: string, body: object) => app.inject({ method: 'POST', url: `/api${url}`, payload: body })
const body = (params: Record<string, unknown>, over: Record<string, unknown> = {}) => ({ pipelineId: 'film', params, ...over })
async function queued(params: Record<string, unknown>, over: Record<string, unknown> = {}): Promise<Run> {
  const r = await post('/runs', body(params, over))
  assert.equal(r.statusCode, 201, r.body)
  return r.json() as Run
}
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
const work = (runId: string, seq = 1, n = 1) => attemptDir(join(dir, 'data'), runId, seq, n)
const json = (...path: string[]) => JSON.parse(readFileSync(join(...path), 'utf8'))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const pids = (at: string) => existsSync(join(at, 'pids.txt')) ? readFileSync(join(at, 'pids.txt'), 'utf8').trim().split('\n').map(Number) : []
async function until(what: string, ok: () => boolean | Promise<boolean>, ms = 10_000) {
  for (const end = Date.now() + ms; !(await ok()); await sleep(20)) if (Date.now() > end) assert.fail(`не дождались: ${what}`)
}
/** Карту держит программа мимо очереди, а отдых записан на час вперёд: команде с картой осталось бы только ждать. */
async function busyCard(): Promise<{ rest: string; free: () => Promise<void> }> {
  const c = spawn('flock', [vars.GPU_LOCK_FILE!, 'sh', '-c', 'echo взят; exec sleep 60'], { stdio: ['ignore', 'pipe', 'ignore'], detached: true })
  children.add(c)
  await new Promise<void>((r) => c.stdout!.once('data', () => r()))
  const rest = String(Math.round(Date.now() / 1000) + 3600)
  await writeFile(vars.GPU_COOLDOWN_FILE!, rest)
  return { rest, free: async () => { const gone = new Promise((r) => c.once('exit', r)); process.kill(-c.pid!, 'SIGKILL'); await gone; children.delete(c) } }
}

// ——— описание пайплайна ———

test('каталог: ролик — команда без карты; пример подставлен из файла рядом с движком', () => {
  assert.deepEqual(catalog.problems, [])
  const p = catalog.items.get('film')!.pipeline
  assert.deepEqual([p.kind, p.task, p.vramGb, p.runner!.card, p.runner!.ext], ['video', 'film', 0, false, 'mp4'])
  const spec = p.params.find((x) => x.name === 'film')!
  assert.deepEqual([spec.type, spec.json, spec.required], ['text', true, true])
  assert.equal(JSON.parse(spec.example!).title, 'Пример')
  assert.equal('exampleFile' in spec, false, 'где файл лежит, наружу не говорим')
  // Описание ролика в аргументы не идёт вовсе: программа читает его из job.json.
  assert.ok(!p.runner!.argv.some((a) => a.includes('{param:')))
})

test('описание: `card: false` вместе с памятью карты — ошибка; примера на диске нет — пайплайн живёт без него; кривой пример — ошибка', async () => {
  const p = JSON.parse(await readFile(join(repoPipelines, 'film', 'pipeline.json'), 'utf8')) as Pipeline
  const load = async (name: string, over: object, example?: string) => {
    const at = join(dir, name)
    await mkdir(join(at, 'pipelines', 'film'), { recursive: true })
    await writeFile(join(at, 'pipelines', 'film', 'pipeline.json'), JSON.stringify({ ...p, ...over }))
    if (example !== undefined) {
      await mkdir(join(at, 'film', 'examples', 'queue'), { recursive: true })
      await writeFile(join(at, 'film', 'examples', 'queue', 'film.json'), example)
    }
    return loadPipelines(join(at, 'pipelines'))
  }
  assert.match((await load('о1', { vramGb: 4 })).problems.join(), /card: false.*vramGb/)
  assert.match((await load('о2', { runner: { ...p.runner, card: 'нет' } })).problems.join(), /runner\.card/)
  const bare = await load('о3', {})
  assert.deepEqual(bare.problems, [])
  assert.equal(bare.items.get('film')!.pipeline.params[0]!.example, undefined)
  assert.match((await load('о4', {}, 'это не JSON')).problems.join(), /exampleFile.*JSON/)
})

test('check:pipelines: у команды графа нет — ComfyUI о ней не спрашивают', async () => {
  const comfy = await fakeComfy()
  try {
    const lines: string[] = []
    assert.equal(await checkPipelines(comfy.url, vars.PIPELINES_DIR!, (s) => lines.push(s)), 0, lines.join('\n'))
    assert.match(lines.join('\n'), /film: команда/)
    assert.deepEqual(comfy.seen, [])
  } finally { await comfy.close() }
})

// ——— карта не нужна ———

test('ШАГ 10: карту держит другая программа, а отдых — на час вперёд; ролик всё равно готов сразу и карте ничего не стоит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const card = await busyCard()
  try {
    // Оценка: карты — ноль, а время на часах — из описания пайплайна. Лимит в один кредит ролик не останавливает.
    const q = (await post('/quote', body({ film: film() }, { budgetCredits: 1 }))).json() as Quote
    const est = catalog.items.get('film')!.pipeline.estSeconds
    assert.deepEqual([q.credits, q.seconds, q.wallSeconds, q.steps], [0, 0, est, 1])
    const run = await queued({ film: film() }, { budgetCredits: 1 })
    assert.equal(run.status, 'queued', 'согласия на цену не нужно')
    const lease = await take()
    await executeRun(deps(), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })

    const d = (await getRun(db.pool, run.id))!
    const s = d.steps[0]!
    assert.equal(s.status, 'succeeded', s.error ?? '')
    assert.equal(d.run.spentCredits, 0)
    assert.equal(s.result!.gpuSeconds, 0)
    assert.ok(s.result!.wallSeconds! > 0, 'сколько шла программа, видно отдельно')
    assert.equal(s.result!.kind, 'video')
    assert.match(s.result!.path, /\.mp4$/)
    assert.match(readFileSync(join(dir, 'data', 'outputs', s.result!.path), 'utf8'), /16x9 final/)
    assert.deepEqual(d.events.map((e) => e.type).filter((x) => /lock|cool|wait/.test(x)), [])
    const done = d.events.find((e) => e.type === 'step.succeeded')!
    assert.equal(done.payload.gpuSeconds, 0)
    assert.equal(done.payload.wallSeconds, s.result!.wallSeconds)
    assert.equal(readFileSync(vars.GPU_COOLDOWN_FILE!, 'utf8'), card.rest, 'отдых карты после ролика не записан')
    // Журнал: прогон посчитан, секунд карты за ним нет.
    const j = await journal(db.pool, 0)
    assert.deepEqual(j.pipelines.find((x) => x.pipelineId === 'film'), { pipelineId: 'film', runs: 1, gpuSeconds: 0 })
  } finally { await card.free() }
})

test('job.json: описание строкой в `params`, замка и отдыха нет; два формата — два шага одного прогона', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const text = film({ about: 'кавычки «"», перевод\nстроки и $(id); --project /etc' })
  const run = await queued({ film: text, quality: 'draft' }, { vary: { param: 'format', values: ['16x9', '9x16'] }, save: { dir: 'оба' } })
  await executeRun(deps(), await take(), () => true)
  const d = (await getRun(db.pool, run.id))!
  assert.deepEqual(d.steps.map((s) => [s.status, s.variant, s.result!.path]), [
    ['succeeded', '16x9', 'оба/результат__16x9.mp4'], ['succeeded', '9x16', 'оба/результат__9x16.mp4']])
  const at = work(run.id, 2)
  const cli = catalog.items.get('film')!.pipeline.runner!.argv[1]!
  const argv = ['node', cli, 'render', '--job', join(at, 'job.json'), '--out', join(at, 'out')]
  assert.deepEqual(json(at, 'job.json'), {
    argv, killAfterMs: 1000, run: run.id, seq: 2, attempt: 1,
    params: { film: text, format: '9x16', quality: 'draft' },
    lock: null, duty: null, marks: { SEPIA_RUN_ID: run.id, SEPIA_ATTEMPT: '1' },
  })
  const seen = json(at, 'seen.json')
  assert.deepEqual(seen.args, argv.slice(2), 'в аргументы из описания не попало ничего')
  assert.deepEqual([seen.film, seen.format, seen.quality, seen.lock], [JSON.parse(text), '9x16', 'draft', null])
})

// ——— из запроса — только описание ———

test('из запроса — только JSON-описание: путь, ключ программы, список и лишний параметр — 400 до очереди', async () => {
  for (const [why, params] of [
    ['путь к файлу', { film: '/etc/passwd' }], ['относительный путь', { film: '../../film.json' }], ['вход fs:', { film: 'fs:outputs/film.json' }],
    ['ключ программы', { film: '--project /srv/x' }], ['путь, но в кавычках JSON', { film: '"/etc/passwd"' }], ['список', { film: '[]' }], ['null', { film: 'null' }],
    ['объект вместо строки', { film: { film: 1 } }], ['лишний параметр', { film: film(), project: '/srv/x' }], ['формат не из списка', { film: film(), format: '--project' }],
    ['описания нет', {}], ['длиннее предела', { film: film({ about: 'а'.repeat(200_001) }) }],
  ] as const) {
    for (const url of ['/quote', '/runs']) assert.equal((await post(url, body(params))).statusCode, 400, `${why}: ${url}`)
  }
  for (const nodes of [{ job: { out: '/srv/x' } }, { job: { film: '/etc/passwd' } }, { job: { argv: '--project' } }]) {
    assert.equal((await post('/quote', body({ film: film() }, { nodes }))).statusCode, 400, `правкой ноды: ${JSON.stringify(nodes)}`)
  }
  assert.match((await post('/quote', body({ film: '{"film": 1,}' }))).json().message, /«film».*JSON.*position 11/, 'сказано, где сломано')
})

// ——— сбои и «Стоп» ———

test('ошибка описания: шаг failed, причина — последние строки, которые движок сказал в stderr; карте — ноль', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await queued({ film: film({ scenes: [] }) })
  await assert.rejects(executeRun(deps(), await take(), () => true), /упало шагов: 1 из 1/)
  const d = (await getRun(db.pool, run.id))!
  assert.deepEqual([d.steps[0]!.status, d.steps[0]!.failure, d.run.spentCredits], ['failed', 'execution_error', 0])
  assert.match(d.steps[0]!.error!, /кодом 1.*scenes: нужна хотя бы одна сцена\nошибок в описании: 1$/s)
  assert.equal(d.events.find((e) => e.type === 'step.failed')!.payload.gpuSeconds, 0)
})

for (const [title, how] of [['hang', 'слушает SIGTERM'], ['deaf', 'не слушает SIGTERM — SIGKILL']] as const) {
  test(`«Стоп»: движок (${how}) и его внук погашены, прогон не стоил карте ничего, отдых не записан`, async (t) => {
    if (!db) return t.skip(SKIP_NO_DB)
    await clearLive()
    const card = await busyCard()
    try {
      const run = await queued({ film: film({ title }) })
      const lease = await take()
      let stop = false
      const ended = assert.rejects(executeRun({ ...deps(), stop: () => stop }, lease, () => true), (e: Error) => e.constructor.name === 'RunCancelled')
      await until('движок и внук', () => pids(work(run.id)).length === 2)
      await sleep(300) // пусть поработает: списывать было бы что
      await requestCancel(db.pool, run.id)
      stop = true
      await ended
      const d = (await getRun(db.pool, run.id))!
      assert.deepEqual([d.steps[0]!.status, d.run.spentCredits], ['cancelled', 0])
      await until('процессов нет', () => !pids(work(run.id)).some(alive), 3000)
      const e = d.events.find((x) => x.type === 'step.cancelled')!
      assert.equal(e.payload.gpuSeconds, 0)
      assert.ok(Number(e.payload.wallSeconds) >= 0.3)
      assert.equal(readFileSync(vars.GPU_COOLDOWN_FILE!, 'utf8'), card.rest)
    } finally { await card.free() }
  })
}

test('аренда ушла посреди рендера: попытка погашена, следующая доводит до конца; брошенная карте тоже ничего не стоит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await queued({ film: film({ title: 'abandon' }) })
  let mine = true
  const first = executeRun(deps(), await take(), () => mine)
  await until('движок пошёл', () => pids(work(run.id)).length === 2)
  await sleep(200)
  mine = false
  await first
  await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
  await executeRun(deps(), await take(), () => true)
  const d = (await getRun(db.pool, run.id))!
  assert.deepEqual([d.steps[0]!.status, d.run.spentCredits], ['succeeded', 0])
  assert.ok(json(work(run.id), 'done.json').seconds > 0.1, 'первая попытка работала')
  assert.equal(pids(work(run.id)).some(alive), false)
})

// ——— gate ———

test('gate: ролик во главе очереди ComfyUI не будит, но и память его моделей для себя не просит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  await queued({ film: film() })
  assert.deepEqual((await dbStore(db.pool, 'pc', ['film']).load()).command, { demand: 1, head: true }, 'команда с картой — просит')
  assert.deepEqual((await dbStore(db.pool, 'pc', ['film'], ['film']).load()).command, { demand: 1, head: false })
})

// ——— агент ———

test('MCP: агент узнаёт формат из describe_model, ставит длинное описание прежними инструментами и получает mp4', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  await app.listen({ port: 0, host: '127.0.0.1' })
  const url = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  const client = new Client({ name: 'sepia-test', version: '0.0.0' })
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [MCP], env: { ...getDefaultEnvironment(), SEPIA_URL: url }, stderr: 'ignore' }))
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = (await client.callTool({ name, arguments: args })) as { content: Array<{ text: string }>; structuredContent?: any; isError?: boolean }
    return { text: r.content.map((x) => x.text).join('\n'), data: r.structuredContent, isError: !!r.isError }
  }
  try {
    const task = (await call('list_tasks')).data.tasks.find((x: { id: string }) => x.id === 'film')
    assert.deepEqual([task.label, task.models.length, task.models[0].media], ['Ролик из описания', 1, null])
    const about = (await call('describe_model', { task: 'film' })).data
    const spec = about.settings.find((x: { name: string }) => x.name === 'film')
    assert.deepEqual([spec.required, spec.json, JSON.parse(spec.example).title], [true, true, 'Пример'])

    const bad = await call('quote', { task: 'film', settings: { film: '/etc/passwd' } })
    assert.ok(bad.isError)
    assert.match(bad.text, /JSON/)

    // Длинное описание — больше ста тысяч знаков кириллицей: доходит слово в слово.
    const long = film({ about: 'Очередь. '.repeat(12_000) })
    const a = { task: 'film', settings: { film: long, format: '9x16', quality: 'draft' } }
    const q = await call('quote', a)
    assert.ok(!q.isError, q.text)
    assert.equal(q.data.total.credits, 0)
    assert.ok(q.data.runs[0].wallSeconds > 0)
    assert.match(q.text, /карта не нужна/)
    const started = await call('start_run', a)
    assert.ok(!started.isError, started.text)
    const { id } = started.data.runs[0]
    assert.ok(started.text.length < 10_000, 'описание назад агенту не возвращаем: контекст не резиновый')
    const lease = await take()
    await executeRun(deps(), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    assert.equal((await call('wait_run', { runId: id })).data.status, 'succeeded')
    const files = (await call('get_results', { runId: id })).data.files
    assert.deepEqual([files.length, files[0].kind], [1, 'video'])
    assert.match(files[0].item, /^fs:outputs\/.*\.mp4$/)
    assert.equal(json(work(id), 'job.json').params.film, long)
  } finally { await client.close() }
})
