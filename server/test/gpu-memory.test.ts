// Шаг 9в: память одной карты (docs/steps/09v-gpu-memory.md).
// Картинка и голос на одной карте в 16 ГБ вместе не живут: после картинки свой ComfyUI держит модели, а голосу (прогону-
// команде) нужна свободная память. Здесь — голова gate (`decide`, чистая: часы, служба и ComfyUI — входы) и воркер,
// который берёт прогон по виду его исполнителя и сверяет `vramGb` со свободной памятью. Карту и настоящий ComfyUI тесты
// не трогают: память — подставной вывод nvidia-smi и строка `executors`, программа — подделка `fixtures/fake-command.ts`.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { decide, newMemory, tick, type ComfyView, type Decision, type GateIO, type GateTimes, type Inputs, type Memory, type UnitInfo } from '../src/gate.ts'
import { dbStore, gpuMemory } from '../src/gate-io.ts'
import { clockOf, commandReadiness, gateReadiness, publish, setHold, type Publish } from '../src/executor.ts'
import { workerLoop } from '../src/worker.ts'
import { claim, finish, peekNext } from '../src/lease.ts'
import { createRun } from '../src/runs.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import type { RunDetail } from '../../shared/types.ts'
import { PNG } from './fake-comfy.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const FAKE = new URL('./fixtures/fake-command.ts', import.meta.url).pathname
const WORKER = new URL('../src/worker-main.ts', import.meta.url).pathname
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * Голос-подделка с памятью: строка → WAV тишины, считает `ms` миллисекунд. `vramGb: 4` — столько памяти карты ей нужно
 * (у настоящего голоса lantern — 2 ГБ, у Qwen3-TTS — около 5): сверку с картой делает воркер, программа о ней не знает.
 */
const voice = {
  id: 'fake-voice', title: 'Подделка-голос', description: 'Строка → звук, без карты', kind: 'audio',
  params: [
    { name: 'text', type: 'text', label: 'Фразы', node: 'job', input: 'text', required: true, max: 40 },
    { name: 'ms', type: 'int', label: 'Сколько считать, мс', node: 'job', input: 'ms', default: 50, min: 0, max: 60000 },
  ],
  each: { param: 'text', max: 5 },
  output: { node: 'job', input: 'out' },
  runner: { kind: 'command', argv: [process.execPath, FAKE, '--text', '{param:text}', '--ms', '{param:ms}', '--wav', '{out}/line.wav'], ext: 'wav' },
  vramGb: 4, estSeconds: 1, models: [],
}

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
let mineDir: string
before(async () => {
  db = await testDb()
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-9v-'))
  mineDir = join(dataDir, 'mine')
  await mkdir(join(mineDir, voice.id), { recursive: true })
  await writeFile(join(mineDir, voice.id, 'pipeline.json'), JSON.stringify(voice))
  await mkdir(join(dataDir, 'uploads'), { recursive: true })
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
  // Встроенные пайплайны (картинки — графы ComfyUI) и свой голос из «чужой» папки — как у владельца.
  catalog = await loadPipelines(repoPipelines, mineDir)
})
// Воркеры-процессы теста: упади тест посреди — ни один не должен остаться ждать работы после него.
const started = new Set<ChildProcess>()
after(async () => {
  for (const c of started) c.kill('SIGKILL')
  await db?.drop()
})

/**
 * Окружение воркера: настоящий `worker-main.ts` (готовность, причины, отпускание — как у владельца), своя база,
 * ComfyUI — закрытый порт: он «не отвечает». Пайплайны — встроенные и свой голос из «чужой» папки.
 */
const env = (extra: Record<string, string> = {}) => ({
  DATABASE_URL: db!.url, COMFY_URL: 'http://127.0.0.1:9', COMFY_POLL_MS: '10', DATA_DIR: dataDir,
  PIPELINES_DIR: repoPipelines, MINE_PIPELINES_DIR: mineDir, SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), SEPIA_ALLOWED_HOSTS: 'localhost:80', ...extra,
})
function startWorker(e: Record<string, string>, name: string) {
  const child: ChildProcess = spawn(process.execPath, [WORKER], { env: { ...process.env, ...e, WORKER_NAME: name }, stdio: ['ignore', 'pipe', 'pipe'] })
  started.add(child)
  let out = ''
  child.stdout!.on('data', (b: Buffer) => { out += b.toString() })
  child.stderr!.on('data', (b: Buffer) => { out += b.toString() })
  const exited = new Promise<void>((r) => child.once('exit', () => { started.delete(child); r() }))
  return {
    log: () => out,
    stop: async () => { child.kill('SIGTERM'); await exited },
    /** SIGTERM и ждать выхода не дольше `ms`. Не вышел — SIGKILL (тест не висит) и false. */
    stopWithin: async (ms: number) => {
      child.kill('SIGTERM')
      const ok = await Promise.race([exited.then(() => true), sleep(ms).then(() => false)])
      if (!ok) { child.kill('SIGKILL'); await exited }
      return ok
    },
  }
}
/** Прогон так, как его видит клиент: `GET /runs/:id`. */
async function seen(id: string): Promise<RunDetail> {
  const app = buildApp({ config: loadConfig(env()), catalog, pool: db!.pool })
  const res = await app.inject({ url: `/runs/${id}` })
  assert.equal(res.statusCode, 200, res.body)
  return res.json()
}
/** Ждать, пока условие станет правдой; не дождались за срок — false (тест скажет словами, а не повиснет). */
async function until(ok: () => Promise<boolean>, ms: number): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await ok()) return true
  return false
}
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
const image = () => createRun(db!.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
/** Голос по строкам; `dir` — своя папка результатов: имена `line-N` в общей папке у следующего теста стали бы `-2`. */
const speech = (lines: string[], ms = 50, dir?: string) =>
  createRun(db!.pool, catalog.items.get(voice.id)!.pipeline, { pipelineId: voice.id, params: { ms }, items: lines, ...(dir ? { save: { dir } } : {}) }, 600)

const MIN = 60_000
const T0 = Date.parse('2026-12-11T12:00:00Z')
const TIMES: GateTimes = { freeAfterMs: 2 * MIN, stopAfterMs: 20 * MIN, recentMs: 10 * MIN, startTimeoutMs: 4 * MIN, retryMs: 5 * MIN }
const MAIN_PID = 4242

/** ComfyUI нашей службы: поднят, порт слушает её главный процесс, очередь пуста. Картинка закончилась в `finishedMs`. */
const ownIdle = (finishedMs: number | null): { unit: UnitInfo; comfy: ComfyView } => ({
  unit: { installed: true, active: 'active', mainPid: MAIN_PID, detail: '' },
  comfy: { up: true, vramUsedMb: 14_000, vramTotalMb: 16_000, running: [], pending: [], lastFinishedMs: finishedMs, listenerPid: MAIN_PID, foreignBusy: false },
})

/**
 * Обороты gate по чистой `decide`: каждые 3 секунды, память переходит из ответа в следующий вход — как в `tick`.
 * `world(now)` — что gate видит на этом обороте. Возвращает все решения по порядку.
 */
function turns(world: (now: number) => Omit<Inputs, 'now' | 'control'>, from: number, ms: number, m: Memory = newMemory(from)): { all: Decision[]; mem: Memory } {
  const all: Decision[] = []
  for (let now = from; now < from + ms; now += 3000) {
    const d = decide({ now, control: { desired: 'auto', desiredAtMs: null, holdUntilMs: null }, ...world(now) }, m, TIMES)
    all.push(d)
    m = d.next
  }
  return { all, mem: m }
}
const count = (ds: Decision[], a: string) => ds.filter((d) => d.actions.includes(a as never)).length

test('ШАГ 9в: «картинка → голос» не виснет — свой ComfyUI без работы выгружается на первом же обороте', () => {
  // Картинка только что закончилась: ComfyUI держит её модели. В очереди sepia один прогон — голос (команда), он первый.
  // До шага 9в gate считал его «работой для ComfyUI»: простой не начинался, /free не наступал никогда, а голос ждал памяти.
  const { all } = turns(() => ({ ...ownIdle(T0 - 5000), load: { demand: 1, busy: 0, inflight: 0, command: { demand: 1, head: true } } }), T0, 10 * MIN)
  assert.deepEqual(all[0]!.actions, ['free'], 'первый же оборот — выгрузить модели своего ComfyUI')
  assert.equal(all[0]!.state, 'ready')
  assert.equal(count(all, 'stop'), 0, 'гасить не за что: прошло меньше 20 минут простоя')
})

test('ШАГ 9в: /free ради команды — ровно один раз, пока свой ComfyUI снова не поработал', () => {
  // Голос первый (его ведут), за ним картинка: работа для ComfyUI есть, поэтому простой не наступает — но и голос не
  // должен получать /free на каждом обороте: модели уже выгружены, второй вызов только сбил бы следующую картинку.
  const voiceFirst = { demand: 2, busy: 1, inflight: 0, command: { demand: 1, head: true } }
  const first = turns(() => ({ ...ownIdle(T0 - 5000), load: voiceFirst }), T0, 10 * MIN)
  assert.equal(count(first.all, 'free'), 1, 'двести оборотов — один /free')
  assert.equal(count(first.all, 'stop'), 0, 'картинка ждёт — ComfyUI держим')
  // ComfyUI посчитал картинку (снова держит модели), и следующей опять идёт голос: выгрузить можно ещё раз — один.
  const t1 = T0 + 10 * MIN
  const again = turns(() => ({ ...ownIdle(t1 + 1000), load: voiceFirst }), t1 + 3000, 10 * MIN, first.mem)
  assert.equal(count(again.all, 'free'), 1)
})

test('ШАГ 9в: чужой ComfyUI (запущен руками) держит память — голос ждёт, а ComfyUI не получает ни /free, ни stop', () => {
  // Порт слушает не главный процесс нашей службы: это ComfyUI владельца. В его памяти может быть его работа.
  const foreign = (finishedMs: number | null): { unit: UnitInfo; comfy: ComfyView } => ({
    unit: { installed: true, active: 'inactive', mainPid: null, detail: '' },
    comfy: { ...ownIdle(finishedMs).comfy, listenerPid: 99_999 },
  })
  const voiceFirst = { demand: 1, busy: 0, inflight: 0, command: { demand: 1, head: true } }
  const { all } = turns(() => ({ ...foreign(T0 - 5000), load: voiceFirst }), T0, 60 * MIN)
  assert.equal(count(all, 'free'), 0, 'час ожидания — ни одного /free чужому')
  assert.equal(count(all, 'stop'), 0, 'и ни одного stop')
  assert.ok(all.every((d) => d.state === 'external' && !d.owned))
  // Тот же чужой ComfyUI ещё поднимается (порт держит, HTTP молчит): тоже не трогаем и второй рядом не запускаем.
  const rising = turns(() => ({ ...foreign(null), comfy: { ...foreign(null).comfy, up: false }, load: voiceFirst }), T0, 10 * MIN)
  assert.equal(count(rising.all, 'free') + count(rising.all, 'stop') + count(rising.all, 'start'), 0)
})

test('ШАГ 9в: голос в очереди не будит спящий ComfyUI; картинка за ним — будит', () => {
  // ComfyUI нашей службы погашен лестницей простоя. Голосу он не нужен, а запущенный ComfyUI отнял бы у него память.
  const asleep: { unit: UnitInfo; comfy: ComfyView } = {
    unit: { installed: true, active: 'inactive', mainPid: null, detail: '' },
    comfy: { up: false, vramUsedMb: null, vramTotalMb: null, running: [], pending: [], lastFinishedMs: null, listenerPid: null, foreignBusy: false },
  }
  const voiceOnly = turns(() => ({ ...asleep, load: { demand: 1, busy: 1, inflight: 0, command: { demand: 1, head: true } } }), T0, 10 * MIN)
  assert.equal(count(voiceOnly.all, 'start'), 0, 'только голос — службу не запускаем')
  assert.equal(voiceOnly.all.at(-1)!.state, 'sleeping')
  // За голосом встала картинка: вот ей ComfyUI нужен — поднимаем заранее, пока голос считает.
  const withImage = decide({ now: T0 + 10 * MIN, control: { desired: 'auto', desiredAtMs: null, holdUntilMs: null }, ...asleep, load: { demand: 2, busy: 1, inflight: 0, command: { demand: 1, head: true } } }, voiceOnly.mem, TIMES)
  assert.deepEqual(withImage.actions, ['start'])
})

test('ШАГ 9в: память карты — по nvidia-smi; gate видит её и когда ComfyUI спит', async () => {
  // Подставной вывод nvidia-smi: «занято, всего» в МиБ, строка на карту.
  const asked: string[][] = []
  const smi = async (cmd: string, args: string[]) => { asked.push([cmd, ...args]); return { stdout: '1234, 16311\n', stderr: '' } }
  assert.deepEqual(await gpuMemory(smi), { usedMb: 1234, totalMb: 16311 })
  assert.equal(asked[0]![0], 'nvidia-smi')
  assert.ok(asked[0]!.includes('--query-gpu=memory.used,memory.total'), asked[0]!.join(' '))
  assert.deepEqual(await gpuMemory(async () => ({ stdout: '500, 8000\n9000, 24000\n', stderr: '' })), { usedMb: 500, totalMb: 8000 }, 'карт две — берём первую')
  assert.equal(await gpuMemory(async () => { throw new Error('spawn nvidia-smi ENOENT') }), null, 'nvidia-smi нет — память неизвестна, а не 0')
  assert.equal(await gpuMemory(async () => ({ stdout: 'No devices were found\n', stderr: '' })), null)

  // Оборот gate: ComfyUI спит, служба погашена — память всё равно известна и уходит в строку executors.
  const published: Publish[] = []
  let comfyUp = false
  let smiOut = '1234, 16311\n'
  const io: GateIO = {
    now: () => T0, log: () => {},
    store: {
      control: async () => ({ desired: 'auto', desiredAtMs: null, holdUntilMs: null }),
      load: async () => ({ demand: 0, busy: 0, inflight: 0 }),
      ourJobs: async () => new Map(), publish: async (p) => { published.push(p) }, clearUp: async () => {}, clearHold: async () => {},
    },
    comfy: {
      probe: async () => comfyUp
        ? { up: true, vramUsedMb: 9000, vramTotalMb: 16000, running: [], pending: [], lastFinishedMs: null, listenerPid: MAIN_PID, starterPids: [] }
        : { up: false, vramUsedMb: null, vramTotalMb: null, running: [], pending: [], lastFinishedMs: null, listenerPid: null, starterPids: [] },
      free: async () => {},
    },
    gpu: { memory: () => gpuMemory(async () => ({ stdout: smiOut, stderr: '' })) },
    unit: { show: async () => ({ installed: true, active: comfyUp ? 'active' : 'inactive', mainPid: comfyUp ? MAIN_PID : null, detail: '' }), start: async () => {}, stop: async () => {}, resetFailed: async () => {} },
  }
  await tick(io, newMemory(T0), TIMES)
  assert.deepEqual([published[0]!.vramUsedMb, published[0]!.vramTotalMb], [1234, 16311])
  // ComfyUI поднят: источник тот же — nvidia-smi (вся карта по драйверу), а не system_stats ComfyUI.
  comfyUp = true
  await tick(io, newMemory(T0), TIMES)
  assert.deepEqual([published[1]!.vramUsedMb, published[1]!.vramTotalMb], [1234, 16311])
  // nvidia-smi не ответил — как до шага: что сказал ComfyUI.
  smiOut = 'No devices were found\n'
  await tick(io, newMemory(T0), TIMES)
  assert.deepEqual([published[2]!.vramUsedMb, published[2]!.vramTotalMb], [9000, 16000])
})

test('ШАГ 9в: оборот gate зовёт /free своего ComfyUI ради команды и пишет в журнал, зачем, — не «простой»', async () => {
  const logs: string[] = []
  let frees = 0
  const own = ownIdle(T0 - 30_000)
  const io: GateIO = {
    now: () => T0, log: (m) => { logs.push(m) },
    store: {
      control: async () => ({ desired: 'auto', desiredAtMs: null, holdUntilMs: null }),
      load: async () => ({ demand: 2, busy: 0, inflight: 0, command: { demand: 1, head: true } }),
      ourJobs: async () => new Map(), publish: async () => {}, clearUp: async () => {}, clearHold: async () => {},
    },
    comfy: { probe: async () => ({ ...own.comfy, starterPids: [] }), free: async () => { frees++ } },
    unit: { show: async () => own.unit, start: async () => {}, stop: async () => {}, resetFailed: async () => {} },
  }
  await tick(io, newMemory(T0 - 60_000), TIMES)
  assert.equal(frees, 1)
  const line = logs.find((m) => m.includes('/free'))
  assert.match(line ?? '', /следующей идёт команда/, logs.join(' | '))
})

test('ШАГ 9в: gate видит очередь по исполнителям — сколько прогонов-команд и первая ли команда; шаг команды — не задача ComfyUI', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const store = dbStore(db.pool, 'pc', [voice.id]) // gate-main берёт список команд из каталога: у кого есть `runner`
  const pic = await image()
  const say = await speech(['Раз.'])
  assert.deepEqual(await store.load(), { demand: 2, busy: 0, inflight: 0, command: { demand: 1, head: false } }, 'первой стоит картинка')
  const l1 = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  assert.equal(l1.runId, pic.id)
  assert.deepEqual(await store.load(), { demand: 2, busy: 1, inflight: 0, command: { demand: 1, head: false } }, 'картинку ведут')
  assert.ok(await finish(db.pool, l1, { status: 'succeeded' }))
  assert.deepEqual(await store.load(), { demand: 1, busy: 0, inflight: 0, command: { demand: 1, head: true } }, 'картинка готова — первым стал голос')
  const l2 = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  assert.equal(l2.runId, say.id)
  // Шаг голоса «на карте» (submitted): это программа, а не задача ComfyUI — гасить ComfyUI он не мешает.
  await db.pool.query("UPDATE steps SET status = 'submitted', provider_job_id = 'cmd:x:1' WHERE run_id = $1 AND seq = 1", [say.id])
  await image() // за голосом встала новая картинка: голос всё равно первый — его ведут
  assert.deepEqual(await store.load(), { demand: 2, busy: 1, inflight: 0, command: { demand: 1, head: true } })
})

test('ШАГ 9в: воркер берёт прогон-команду, когда ComfyUI не готов; прогон-граф за ней по-прежнему ждёт ComfyUI', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-готовность-${process.pid}`
  // Gate жив и знает память (свободно 15 ГБ из 16), а ComfyUI только поднимается; сам ComfyUI — закрытый порт. До шага 9в
  // воркер не брал ничего: «жду ComfyUI: запускается…».
  const stopGate = fakeGate(name, 'starting', () => 1024, 300, 'запускается…')
  const say = await speech(['Раз.', 'Два слова.'])
  const pic = await image()
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'готовность')
  try {
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 20_000), `голос не готов:\n${w.log()}`)
    const voiced = await seen(say.id)
    assert.deepEqual(voiced.steps.map((s) => [s.status, s.result?.kind, s.result?.seconds]), [['succeeded', 'audio', 0.4], ['succeeded', 'audio', 1]])
    // Картинке ComfyUI нужен: её не берут, у неё причина — от gate, как до шага.
    assert.ok(await until(async () => (await seen(pic.id)).run.reason === 'жду ComfyUI: запускается…', 10_000), `${(await seen(pic.id)).run.reason}\n${w.log()}`)
    const waiting = await seen(pic.id)
    assert.equal(waiting.run.status, 'queued')
    assert.equal(waiting.run.attempt, 0, 'картинку не брали ни разу')
    assert.deepEqual(waiting.steps.map((s) => s.status), ['pending'])
  } finally {
    await stopGate()
    await w.stop()
  }
})

/** Строка executors так, как её пишет gate: состояние ComfyUI и память карты по nvidia-smi (МиБ), пульс — сейчас. */
const gateSays = (name: string, state: Publish['state'], usedMb: number, totalMb = 16_384) =>
  publish(db!.pool, name, { state, reason: '', since: Date.now(), owned: false, vramUsedMb: usedMb, vramTotalMb: totalMb, queue: [] })
/**
 * Подставной gate: раз в `everyMs` «спрашивает nvidia-smi» (`usedMb()`) и пишет строку executors, как `tick`. Время снимка
 * (`at`) — до замера: что случилось после него, снимок не видит. Возвращает функцию «остановить».
 */
function fakeGate(name: string, state: Publish['state'], usedMb: () => Promise<number> | number, everyMs: number, reason = '') {
  let on = true
  const loop = (async () => {
    while (on) {
      const at = Date.now()
      const used = await usedMb()
      await publish(db!.pool, name, { state, reason, since: at, owned: false, vramUsedMb: used, vramTotalMb: 16_384, queue: [], at })
      await sleep(everyMs)
    }
  })()
  return async () => { on = false; await loop }
}
/** Типы событий ожидания у прогона: почему его не брали или отпустили. */
const waits = (d: RunDetail) => d.events.map((e) => e.type).filter((x) => x.startsWith('run.waiting_'))
/** Папки попыток прогона: `data/work/<прогон>/<шаг>-<n>` — есть папка, значит, программу запускали. */
const workOf = (runId: string) => join(dataDir, 'work', runId)

test('ШАГ 9в: памяти карты не хватает — голос ждёт с причиной, программа не запущена, ничего не списано; память освободилась — готов', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-память-${process.pid}`
  // Голосу нужно 4 ГБ (vramGb). Карта 16 ГБ, занято 15: свободен 1 ГБ. ComfyUI спит — карту держит кто-то ещё.
  await gateSays(name, 'sleeping', 15_360)
  const say = await speech(['Раз.'])
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'память')
  try {
    const why = 'жду память карты: нужно 4 ГБ, свободно 1 из 16 ГБ'
    assert.ok(await until(async () => (await seen(say.id)).run.reason === why, 10_000), `${(await seen(say.id)).run.reason}\n${w.log()}`)
    await sleep(2500) // воркер не крутится «взял — отпустил»: пока памяти нет, прогон не берут вовсе
    let r = await seen(say.id)
    assert.equal(r.run.status, 'queued')
    assert.equal(r.run.reason, why)
    assert.equal(r.run.attempt, 0, 'не брали ни разу')
    assert.equal(r.run.spentCredits, 0, 'ничего не списано')
    assert.equal(existsSync(workOf(say.id)), false, 'программа не запускалась')
    // Ожидание памяти — своё событие, как в телеметрии (`waiting_memory`): «нет связи с ComfyUI» здесь было бы неправдой.
    assert.deepEqual(waits(r), ['run.waiting_memory'])
    // Память держит ComfyUI, запущенный руками: в причине — что его не трогаем (выгружать его вправе только владелец).
    await gateSays(name, 'external', 15_360)
    assert.ok(await until(async () => (await seen(say.id)).run.reason === `${why} · ComfyUI запущен не нами — его не трогаю`, 20_000), `${(await seen(say.id)).run.reason}`)
    // Владелец закрыл свой ComfyUI: занято 1 ГБ из 16 — голос идёт.
    await gateSays(name, 'sleeping', 1024)
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 30_000), w.log())
    r = await seen(say.id)
    assert.deepEqual(r.steps.map((s) => [s.status, s.result?.kind]), [['succeeded', 'audio']])
    assert.equal(r.run.reason, null)
    assert.ok(!waits(r).includes('run.waiting_comfy'), waits(r).join(', '))
    assert.ok(r.events.some((e) => e.type === 'run.memory_back'), 'память освободилась — причина снята своим событием')
  } finally {
    await w.stop()
  }
})

/** Попытки прогона по папкам и итог каждой (`done.json` сторожа): сколько раз запускали программу и сколько секунд она шла. */
const attemptsOf = (runId: string) => existsSync(workOf(runId)) ? readdirSync(workOf(runId)).sort() : []
const secondsOf = (runId: string, attempt: string) => (JSON.parse(readFileSync(join(workOf(runId), attempt, 'done.json'), 'utf8')) as { seconds: number }).seconds

test('ШАГ 9в: память кончилась посреди прогона — воркер отпускает его перед следующим шагом с причиной; готовое не повторяется, лишнего не списано', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-посреди-${process.pid}`
  let used = 1024 // памяти вдоволь: занят 1 ГБ из 16
  const stopGate = fakeGate(name, 'sleeping', () => used, 300) // gate снимает память раз в 300 мс
  const say = await speech(['Раз.', 'Два слова.'], 1500, 'посреди')
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'посреди')
  try {
    // Первая фраза считается — и в этот момент владелец открыл игру: занято 15 ГБ из 16. Перед второй фразой воркер
    // сверяется со снимком, снятым уже после первой: игра в нём есть, своей программы — нет.
    assert.ok(await until(async () => (await seen(say.id)).steps[0]?.status === 'submitted', 10_000), w.log())
    used = 15_360
    const why = 'жду память карты: нужно 4 ГБ, свободно 1 из 16 ГБ'
    assert.ok(await until(async () => { const r = await seen(say.id); return r.run.status === 'queued' && r.run.reason === why }, 15_000),
      `${JSON.stringify((await seen(say.id)).run)}\n${w.log()}`)
    let r = await seen(say.id)
    assert.deepEqual(r.steps.map((s) => s.status), ['succeeded', 'pending'], 'первая фраза досчитана, вторая не начата')
    assert.equal(r.run.attempt, 1, 'взят один раз и отпущен, а не брошен')
    assert.deepEqual(attemptsOf(say.id), ['1-1'], 'вторую фразу не запускали')
    assert.equal(r.run.spentCredits, Math.ceil(secondsOf(say.id, '1-1')), 'списано только то, что карта отработала за первую фразу')
    const released = r.events.filter((e) => e.type.startsWith('run.waiting_'))
    assert.deepEqual(released.map((e) => [e.type, e.payload.reason]), [['run.waiting_memory', why]], 'отпущен ради памяти — так и записано')
    // Игру закрыли — прогон продолжается со второй фразы.
    used = 1024
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 30_000), w.log())
    r = await seen(say.id)
    assert.deepEqual(r.steps.map((s) => [s.status, s.result?.seconds]), [['succeeded', 0.4], ['succeeded', 1]])
    assert.deepEqual(attemptsOf(say.id), ['1-1', '2-1'], 'по одному запуску на фразу: первая не повторялась')
    assert.equal(r.run.spentCredits, Math.ceil(secondsOf(say.id, '1-1')) + Math.ceil(secondsOf(say.id, '2-1')))
    assert.deepEqual(r.steps.map((s) => s.result?.path), ['посреди/line-1__fake-voice.wav', 'посреди/line-2__fake-voice.wav'], 'файлов два, без -2: дубля нет')
  } finally {
    await stopGate()
    await w.stop()
  }
})

test('ШАГ 9в: память карты неизвестна — прогон-команда не стартует вслепую, а ждёт с причиной; gate ожил и знает память — идёт', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-вслепую-${process.pid}`
  // Gate когда-то писал строку — памяти вдоволь, — но пульс давно старый: gate молчит так же, как для графа
  // (`GET /executor` — offline). Старым числам не верим: за это время владелец мог открыть игру.
  await gateSays(name, 'sleeping', 1024)
  await db.pool.query("UPDATE executors SET heartbeat = now() - interval '20 minutes' WHERE name = $1", [name])
  const say = await speech(['Раз.'])
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'вслепую')
  try {
    const silent = 'память карты неизвестна — gate молчит'
    assert.ok(await until(async () => (await seen(say.id)).run.reason === silent, 10_000), `${(await seen(say.id)).run.reason}\n${w.log()}`)
    await sleep(1500)
    let r = await seen(say.id)
    assert.equal(r.run.status, 'queued')
    assert.equal(r.run.attempt, 0, 'не брали ни разу')
    assert.equal(r.run.spentCredits, 0)
    assert.equal(existsSync(workOf(say.id)), false, 'программа не запускалась')
    // Gate жив, но памяти не знает: nvidia-smi не ответил, ComfyUI спит — чисел нет. Тоже не идём, причина — своя.
    await publish(db.pool, name, { state: 'sleeping', reason: '', since: Date.now(), owned: false, vramUsedMb: null, vramTotalMb: null, queue: [] })
    assert.ok(await until(async () => (await seen(say.id)).run.reason === 'память карты неизвестна — nvidia-smi не ответил', 20_000), `${(await seen(say.id)).run.reason}`)
    assert.equal((await seen(say.id)).run.attempt, 0)
    // Gate знает память, её хватает — голос идёт.
    await gateSays(name, 'sleeping', 1024)
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 30_000), w.log())
    r = await seen(say.id)
    assert.equal(r.run.reason, null)
  } finally {
    await w.stop()
  }
})

test('ШАГ 9в: пауза «Играю до …» — одно правило для графа и команды: gate молчит, ComfyUI отвечает — граф всё равно не берётся', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-пауза-${process.pid}`
  const holdUntil = Date.now() + 3600_000
  // Владелец нажал «Играю до …» (это пишет сервер), а gate после этого замолчал: пульс давно старый.
  await gateSays(name, 'held', 1024)
  await setHold(db.pool, name, new Date(holdUntil))
  await db.pool.query("UPDATE executors SET heartbeat = now() - interval '20 minutes' WHERE name = $1", [name])
  const pic = await image()
  const claimed: string[] = []
  let asked = 0 // прямых проверок ComfyUI: он «отвечает и готов»
  const stop = new AbortController()
  const loop = workerLoop(db.pool, {
    owner: 'пауза', leaseSeconds: 30, idleMs: 20, exclusive: true, stop: stop.signal, log: () => {},
    ready: () => gateReadiness(db!.pool, name, 15_000, async () => { asked++; return true }),
    work: async (lease) => { claimed.push(lease.runId) },
  })
  try {
    const why = `пауза до ${clockOf(holdUntil)}`
    assert.ok(await until(async () => (await seen(pic.id)).run.reason === why, 5000), `${(await seen(pic.id)).run.reason}`)
    await sleep(500)
    assert.deepEqual(claimed, [], 'пауза владельца держит граф и без gate')
    assert.equal(asked, 0, 'в паузу ComfyUI не спрашивают: его ответ ничего не решает')
    // Команда — то же правило и та же фраза.
    assert.deepEqual(await commandReadiness(db.pool, name, 15_000, 4), { ok: false, reason: why })
    // Пауза снята — граф берётся: gate молчит, поэтому — прежняя прямая проверка ComfyUI.
    await setHold(db.pool, name, null)
    assert.ok(await until(async () => claimed.length === 1, 20_000))
    assert.equal(claimed[0], pic.id)
    assert.ok(asked > 0)
  } finally {
    stop.abort(); await loop
  }
})

test('ШАГ 9в: голова очереди у gate — тот же прогон, что возьмёт claim: один отбор и один порядок, при равном времени — по id', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const store = dbStore(db.pool, 'pc', [voice.id])
  // Два прогона с одним временем постановки (так бывает у двух, поставленных одной транзакцией: now() у них общий).
  // Порядок очереди для людей (`position` в GET /runs) — created_at, затем id. Строку с большим id обновляем первой:
  // в таблице и в индексе она теперь лежит раньше, и порядок «как легли» с порядком по id расходится.
  const say = await speech(['Раз.'])
  const pic = await image()
  const [lo, hi] = [say.id, pic.id].sort()
  for (const id of [hi, lo]) await db.pool.query("UPDATE runs SET created_at = '2026-12-11T12:00:00Z' WHERE id = $1", [id])
  assert.equal((await seen(lo)).run.position, 1, 'для людей первый — меньший id')
  const load = await store.load()
  const next = await peekNext(db.pool)
  const l = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  assert.equal(l.runId, lo, 'claim берёт того, кто первый в очереди для людей')
  assert.equal(next?.runId, l.runId, 'peekNext смотрит на того же, кого возьмёт claim')
  assert.equal(load.command?.head, l.runId === say.id, 'gate решал /free по тому же прогону, который взяли')
  // Взятый идёт — голова у gate он же, а не следующий по времени.
  assert.equal((await store.load()).command?.head, l.runId === say.id)
})

test('ШАГ 9в: перед следующей фразой память — по снимку после конца прошлой: своя программа не считается чужой', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-свой-снимок-${process.pid}`
  const say = await speech(['Раз.', 'Два слова.'], 1500, 'свой-снимок')
  // Карта почти полна: ComfyUI владельца (запущен руками) держит 10 ГБ из 16, голосу нужно 4 — свободно 6, хватает. Пока
  // фраза считается, её программа занимает ещё 4 ГБ: снимок, снятый в это время, видит свободными 2. Gate снимает раз в
  // секунду (настоящий — раз в 3 с), поэтому к концу первой фразы последний снимок почти наверняка снят во время неё.
  const running = async () => (await db!.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM steps WHERE run_id = $1 AND status = 'submitted'", [say.id])).rows[0]!.n > 0
  const stopGate = fakeGate(name, 'external', async () => 10_240 + ((await running()) ? 4096 : 0), 1000)
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'свой-снимок')
  try {
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 30_000), `${JSON.stringify((await seen(say.id)).run)}\n${w.log()}`)
    const r = await seen(say.id)
    assert.equal(r.run.attempt, 1, 'взят один раз: между фразами прогон не отпускали')
    assert.deepEqual(waits(r), [], 'памяти ждать не пришлось: занятое своей же программой — не чужое')
    assert.deepEqual(attemptsOf(say.id), ['1-1', '2-1'])
  } finally {
    await stopGate()
    await w.stop()
  }
})

test('ШАГ 9в: памяти вдоволь и со своей программой — между фразами свежего снимка не ждём', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const name = `9в-вдоволь-${process.pid}`
  // Один снимок, и gate после него не пишет: занят 1 ГБ из 16 — голосу хватит, даже если в этом снимке сидит его программа.
  // Ждать следующего оборота gate перед каждой фразой — это до 3 с на фразу, минуты на сорок фраз: незачем.
  await gateSays(name, 'sleeping', 1024)
  const say = await speech(['Раз.', 'Два.', 'Три.'], 50, 'вдоволь')
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: '600' }), 'вдоволь')
  try {
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'succeeded', 15_000), `${JSON.stringify((await seen(say.id)).steps.map((s) => s.status))}\n${w.log()}`)
    assert.equal((await seen(say.id)).run.attempt, 1)
  } finally {
    await w.stop()
  }
})

/**
 * Голос из двух фраз по 1,5 с; во время первой подставной gate снимает «занято 15 из 16» (в снимке и своя программа) —
 * и замолкает. Перед второй фразой воркер ждёт снимка после неё, а нового не будет. Возвращает прогон и воркера.
 */
async function waitingForSnapshot(tag: string, staleS: string) {
  const name = `9в-${tag}-${process.pid}`
  let used = 1024 // до фразы памяти вдоволь: прогон берут
  const stopGate = fakeGate(name, 'sleeping', () => used, 300)
  const say = await speech(['Раз.', 'Два слова.'], 1500, tag)
  const w = startWorker(env({ EXECUTOR_NAME: name, GATE_STALE_S: staleS }), tag)
  assert.ok(await until(async () => (await seen(say.id)).steps[0]?.status === 'submitted', 10_000), w.log())
  used = 15_360
  await sleep(700) // gate успел снять «не хватает» во время фразы
  await stopGate()
  return { say, w, silentAt: Date.now() }
}
const cancel = async (id: string) => {
  const app = buildApp({ config: loadConfig(env()), catalog, pool: db!.pool })
  const res = await app.inject({ method: 'POST', url: `/runs/${id}/cancel` })
  assert.ok(res.statusCode === 200 || res.statusCode === 202, res.body)
}

test('ШАГ 9в: gate затих после снимка «не хватает», снятого во время фразы, — прогон отпущен с «gate молчит» в пределах GATE_STALE_S', { timeout: 60_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { say, w, silentAt } = await waitingForSnapshot('затих', '3')
  try {
    const why = 'память карты неизвестна — gate молчит'
    assert.ok(await until(async () => { const r = await seen(say.id); return r.run.status === 'queued' && r.run.reason === why }, 10_000),
      `${JSON.stringify((await seen(say.id)).run)}\n${w.log()}`)
    assert.ok(Date.now() - silentAt < 3000 + 2000, `отпущен через ${Date.now() - silentAt} мс после последнего снимка, GATE_STALE_S = 3 с`)
    const r = await seen(say.id)
    assert.deepEqual(r.steps.map((s) => s.status), ['succeeded', 'pending'])
    assert.equal(r.run.attempt, 1)
    assert.deepEqual(attemptsOf(say.id), ['1-1'], 'вторую фразу не запускали')
  } finally {
    await w.stopWithin(10_000)
  }
})

test('ШАГ 9в: воркер остановили (SIGTERM), пока он ждёт свежий снимок памяти, — выходит за секунды и отпускает прогон', { timeout: 60_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  // GATE_STALE_S = 600: молчание gate воркер признал бы через 10 минут — столько же висела бы его остановка.
  const { say, w } = await waitingForSnapshot('sigterm', '600')
  try {
    assert.ok(await until(async () => (await seen(say.id)).steps[0]?.status === 'succeeded', 10_000), w.log())
    await sleep(500) // воркер уже ждёт снимка
    const t0 = Date.now()
    assert.ok(await w.stopWithin(10_000), `воркер не вышел за 10 с после SIGTERM:\n${w.log()}`)
    assert.ok(Date.now() - t0 < 5000, `вышел за ${Date.now() - t0} мс`)
    const r = await seen(say.id)
    assert.equal(r.run.status, 'queued', 'прогон отпущен, а не брошен с живой арендой')
    assert.equal(r.run.reason, 'память карты не проверена — воркер остановлен')
    assert.deepEqual(r.steps.map((s) => s.status), ['succeeded', 'pending'])
    assert.deepEqual(attemptsOf(say.id), ['1-1'], 'вторую фразу не запускали')
  } finally {
    await w.stopWithin(10_000)
  }
})

test('ШАГ 9в: «Стоп», пока воркер ждёт свежий снимок памяти, — прогон остановлен за секунды, вторая фраза не запускалась', { timeout: 60_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const { say, w } = await waitingForSnapshot('стоп', '600')
  try {
    assert.ok(await until(async () => (await seen(say.id)).steps[0]?.status === 'succeeded', 10_000), w.log())
    await sleep(500)
    await cancel(say.id)
    assert.ok(await until(async () => (await seen(say.id)).run.status === 'cancelled', 10_000), `${JSON.stringify((await seen(say.id)).run)}\n${w.log()}`)
    const r = await seen(say.id)
    assert.equal(r.steps[0]!.status, 'succeeded', 'готовая фраза осталась готовой')
    assert.notEqual(r.steps[1]!.status, 'succeeded')
    assert.deepEqual(attemptsOf(say.id), ['1-1'], 'вторую фразу не запускали')
  } finally {
    await w.stopWithin(10_000)
  }
})
