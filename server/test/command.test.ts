// Шаг 9а: исполнитель «команда» на подделке (docs/steps/09a-command-executor.md).
// Прогон запускает не граф ComfyUI, а программу из pipeline.json. Здесь вместо настоящей программы —
// подделка `fixtures/fake-command.ts`; карту тесты не трогают.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim } from '../src/lease.ts'
import { createRun, getRun, requestCancel } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const FAKE = new URL('./fixtures/fake-command.ts', import.meta.url).pathname
const WORKER = new URL('../src/worker-main.ts', import.meta.url).pathname
const FILES = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png', 'h.png']
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
let pipelinesDir: string

/** Описание пайплайна-команды. Программа и её аргументы — здесь, а не в запросе: запрос даёт только значения параметров. */
function commandPipeline(id: string, extra: string[] = []) {
  return {
    id, title: 'Подделка-команда', description: 'Тестовая программа вместо карты', kind: 'image',
    params: [
      { name: 'image', type: 'image', label: 'Файл', node: 'job', input: 'image', required: true },
      { name: 'mode', type: 'text', label: 'Режим', node: 'job', input: 'mode', default: 'ok' },
      { name: 'ms', type: 'int', label: 'Сколько считать, мс', node: 'job', input: 'ms', default: 50, min: 0, max: 60000 },
      { name: 'note', type: 'text', label: 'Заметка', node: 'job', input: 'note', default: '' },
    ],
    each: { param: 'image', max: 50 },
    output: { node: 'job', input: 'out' },
    runner: {
      kind: 'command',
      argv: [process.execPath, FAKE, '--in', '{param:image}', '--out', '{out}', '--mode', '{param:mode}', '--ms', '{param:ms}', '--note', '{param:note}', ...extra],
      ext: 'png',
    },
    vramGb: 0, estSeconds: 1, models: [],
  }
}

before(async () => {
  db = await testDb()
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-cmd-'))
  pipelinesDir = join(dataDir, 'pipelines')
  await mkdir(join(dataDir, 'uploads'), { recursive: true })
  for (const f of FILES) await writeFile(join(dataDir, 'uploads', f), PNG)
  for (const [id, extra] of [['fake-cmd', []], ['fake-cmd-kids', ['--child']]] as const) {
    await mkdir(join(pipelinesDir, id), { recursive: true })
    await writeFile(join(pipelinesDir, id, 'pipeline.json'), JSON.stringify(commandPipeline(id, [...extra])))
  }
  catalog = await loadPipelines(pipelinesDir)
})
// Воркеры-процессы теста: упади тест посреди — ни один не должен остаться ждать работы после него.
const started = new Set<ChildProcess>()
after(async () => {
  for (const c of started) c.kill('SIGKILL')
  await db?.drop()
})

const env = (extra: Record<string, string> = {}) => ({ DATA_DIR: dataDir, PIPELINES_DIR: pipelinesDir, MINE_PIPELINES_DIR: join(dataDir, 'нет-своих'), SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), ...extra })
const deps = (extra: Record<string, string> = {}) => {
  const config = loadConfig(env(extra))
  // ComfyUI команде не нужен: клиент на закрытый порт, любое обращение к нему — ошибка теста.
  return { pool: db!.pool, config, catalog, comfy: new ComfyClient('http://127.0.0.1:9', 10) }
}
const pipe = (id = 'fake-cmd') => catalog.items.get(id)!.pipeline
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
const outDir = (dir: string) => readdir(join(dataDir, 'outputs', dir)).then((x) => x.sort()).catch(() => [] as string[])

/** Все попытки всех шагов прогона: папки `work/<run>/<seq>-<n>`. */
function attempts(runId: string): string[] {
  const root = join(dataDir, 'work', runId)
  return existsSync(root) ? readdirSync(root).map((d) => join(root, d)) : []
}
/** Номера процессов попыток: подделка и её внуки (`fake-pids.txt`), а с `withWatchers` — и сторожа (`pid`). */
function pidsOf(runId: string, withWatchers = false): number[] {
  const read = (f: string) => existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map(Number) : []
  return attempts(runId).flatMap((d) => [...read(join(d, 'fake-pids.txt')), ...(withWatchers ? read(join(d, 'pid')) : [])])
}
const isAlive = (pid: number) => { try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' } }
/** Ждать, пока все процессы прогона погаснут; вернуть тех, кто жив после срока. */
async function survivors(runId: string, ms = 5000): Promise<number[]> {
  const until = Date.now() + ms
  for (;;) {
    const live = pidsOf(runId, true).filter(isAlive)
    if (!live.length || Date.now() > until) return live
    await sleep(50)
  }
}
const doneOf = (dir: string) => existsSync(join(dir, 'done.json')) ? JSON.parse(readFileSync(join(dir, 'done.json'), 'utf8')) as { code: number | null; signal: string | null; seconds: number; abandoned?: boolean } : null

test('загрузка: пайплайн-команда без графа попадает в каталог; ссылка на несуществующий параметр — ошибка описания', async () => {
  assert.ok(catalog.items.get('fake-cmd'), catalog.problems.join('\n'))
  const bad = join(dataDir, 'bad-pipelines')
  await mkdir(join(bad, 'bad-cmd'), { recursive: true })
  const p = commandPipeline('bad-cmd')
  p.runner.argv.push('{param:нет-такого}')
  await writeFile(join(bad, 'bad-cmd', 'pipeline.json'), JSON.stringify(p))
  const c = await loadPipelines(bad)
  assert.equal(c.items.has('bad-cmd'), false)
  assert.match(c.problems.join('\n'), /нет-такого/)
})

test('команда: три шага — три файла, аргументы дошли как есть, без оболочки; списаны стенные секунды', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const marker = join(dataDir, 'ВЗЛОМ')
  // Строка с метасимволами оболочки: через `sh -c` она создала бы файл. Без оболочки это просто текст одного аргумента.
  const note = `привет; touch ${marker} && echo $HOME \`id\``
  const run = await createRun(db.pool, pipe(), { pipelineId: 'fake-cmd', params: { note, ms: 30 }, items: ['a.png', 'b.png', 'c.png'], save: { dir: 'команда' } }, 600)
  const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  await executeRun(deps(), lease, () => true)
  const detail = (await getRun(db.pool, run.id))!
  assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded'])
  assert.deepEqual(await outDir('команда'), ['a__fake-cmd.png', 'b__fake-cmd.png', 'c__fake-cmd.png'])
  assert.equal(existsSync(marker), false, 'оболочки не было: файл-метка не создан')
  const argv = JSON.parse(readFileSync(join(attempts(run.id).sort()[0]!, 'fake-argv.json'), 'utf8')) as string[]
  assert.equal(argv[argv.indexOf('--note') + 1], note, 'строка из запроса — один аргумент, слово в слово')
  assert.match(argv[argv.indexOf('--in') + 1]!, /uploads\/a\.png$/, 'файл-вход — путь, а не содержимое')
  // 1 кредит = 1 секунда; подделка считает ~30 мс плюс запуск Node — каждый шаг вверх до 1 с.
  assert.equal(detail.run.spentCredits, 3)
  assert.ok(detail.steps.every((s) => s.result?.gpuSeconds !== undefined))
  assert.deepEqual(await survivors(run.id), [], 'после прогона процессов не осталось')
})

test('команда: код выхода не 0 — шаг failed с execution_error, в причине — код и хвост вывода', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await createRun(db.pool, pipe(), { pipelineId: 'fake-cmd', params: { mode: 'fail', ms: 0 }, items: ['a.png'], save: { dir: 'упала' } }, 600)
  const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  await assert.rejects(executeRun(deps(), lease, () => true), /упало шагов: 1 из 1/)
  const step = (await getRun(db.pool, run.id))!.steps[0]!
  assert.equal(step.status, 'failed')
  assert.equal(step.failure, 'execution_error')
  assert.match(step.error ?? '', /кодом 3.*упала нарочно/s, 'в причине — код выхода и хвост вывода программы')
})

test('«Стоп» посреди шага: группа процессов погашена (и внук тоже), шаг cancelled, списано отработанное', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await createRun(db.pool, pipe('fake-cmd-kids'), { pipelineId: 'fake-cmd-kids', params: { mode: 'hang' }, items: ['a.png', 'b.png'], save: { dir: 'стоп' } }, 600)
  const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  let stop = false
  setTimeout(() => { stop = true }, 1200)
  await assert.rejects(executeRun({ ...deps(), stop: () => stop }, lease, () => true), (e: Error) => e.constructor.name === 'RunCancelled')
  const detail = (await getRun(db.pool, run.id))!
  assert.equal(detail.steps[0]!.status, 'cancelled')
  assert.equal(detail.steps[1]!.status, 'pending', 'до второго шага не дошли — на карту его не ставили')
  assert.ok(detail.run.spentCredits >= 1, `отработанное списано: ${detail.run.spentCredits}`)
  assert.equal(pidsOf(run.id).length, 2, 'подделка и её внук')
  assert.deepEqual(await survivors(run.id), [], 'вся группа погашена')
})

test('«Стоп», а программа не слушает SIGTERM — через срок отмены SIGKILL всей группе', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await createRun(db.pool, pipe('fake-cmd-kids'), { pipelineId: 'fake-cmd-kids', params: { mode: 'deaf' }, items: ['a.png'], save: { dir: 'глухая' } }, 600)
  const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  let stop = false
  setTimeout(() => { stop = true }, 1000)
  const t0 = Date.now()
  await assert.rejects(executeRun({ ...deps({ CANCEL_TIMEOUT_S: '1' }), stop: () => stop }, lease, () => true), (e: Error) => e.constructor.name === 'RunCancelled')
  assert.ok(Date.now() - t0 < 6000, 'ждали не дольше срока отмены')
  assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'cancelled')
  assert.deepEqual(await survivors(run.id, 1000), [])
})

test('зависла — срок шага: группа погашена, шаг failed с deadline', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const run = await createRun(db.pool, pipe('fake-cmd-kids'), { pipelineId: 'fake-cmd-kids', params: { mode: 'hang' }, items: ['a.png'], save: { dir: 'срок' } }, 600)
  const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
  // Оценка 1 с, истории нет — срок «вслепую»: здесь 2 с.
  await assert.rejects(executeRun(deps({ STEP_DEADLINE_BLIND_S: '2' }), lease, () => true), /упало шагов: 1 из 1/)
  const step = (await getRun(db.pool, run.id))!.steps[0]!
  assert.equal(step.status, 'failed')
  assert.equal(step.failure, 'deadline')
  assert.deepEqual(await survivors(run.id), [])
})

// ——— настоящие kill -9 ———

function startWorker(e: Record<string, string>, name: string) {
  const child: ChildProcess = spawn(process.execPath, [WORKER], { env: { ...process.env, ...e, WORKER_NAME: name }, stdio: ['ignore', 'pipe', 'pipe'] })
  started.add(child)
  let out = ''
  const exited = new Promise<void>((r) => child.once('exit', () => { started.delete(child); r() }))
  const claimed = new Promise<boolean>((resolve) => {
    setTimeout(() => resolve(false), 15_000).unref() // брать нечего (прогон уже закончен) — не висим до срока теста
    child.stdout!.on('data', (b: Buffer) => { out += b.toString(); if (/взял прогон/.test(out)) resolve(true) })
    child.stderr!.on('data', (b: Buffer) => { out += b.toString() })
    void exited.then(() => resolve(false))
  })
  return { child, claimed, exited, log: () => out }
}

test('ШАГ 9а: восемь шагов-команд, воркер убит kill -9 сорок раз — после каждого убийства сирот нет, в конце 8 результатов без дублей', { timeout: 240_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  // Подставной ComfyUI здесь с шага 9а («карта готова»); с шага 9в команде он не нужен — оставлен, чтобы тест держал то же, что тогда.
  const comfy = await fakeComfyRun({ ms: 5 })
  try {
    await clearLive()
    const run = await createRun(db.pool, pipe('fake-cmd-kids'), { pipelineId: 'fake-cmd-kids', params: { ms: 700 }, items: FILES, save: { dir: 'хаос' } }, 600)
    const e = env({ DATABASE_URL: db.url, COMFY_URL: comfy.url, EXECUTOR_NAME: `хаос-команда-${process.pid}`, COMFY_POLL_MS: '10', CANCEL_TIMEOUT_S: '1' })
    // Программа считает 0,7 с, воркер живёт 0–0,9 с после взятия: почти каждое убийство приходится на счёт программы,
    // изредка шаг успевает закончиться — и прогон за сорок убийств дойти до конца не может.
    const KILLS = 40
    let killedMidRun = 0
    for (let k = 1; k <= KILLS; k++) {
      const w = startWorker(e, `жертва-${k}`)
      if (!(await w.claimed)) { w.child.kill('SIGKILL'); await w.exited; assert.fail(`воркер ${k} не взял прогон:\n${w.log()}`) }
      await sleep(Math.random() * 900) // случайный момент: план, бронь, запуск, счёт программы, сбор, запись шага
      w.child.kill('SIGKILL')
      await w.exited
      const { rows } = await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [run.id])
      if (rows[0]!.status === 'running') killedMidRun++
      // Главное: воркера нет — и его программы тоже нет. Сторож гасит группу, как только труба от воркера закрылась.
      assert.deepEqual(await survivors(run.id), [], `после убийства ${k} остались процессы`)
      await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1 AND status = 'running'", [run.id])
    }
    assert.ok(killedMidRun >= KILLS - 4, `почти все убийства — посреди прогона: ${killedMidRun}`)
    const last = startWorker(e, 'последний')
    const deadline = Date.now() + 60_000
    let status = 'running'
    while (Date.now() < deadline) {
      status = (await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [run.id])).rows[0]!.status
      if (status !== 'running' && status !== 'queued') break
      await sleep(50)
    }
    last.child.kill('SIGTERM')
    await last.exited

    const detail = (await getRun(db.pool, run.id))!
    assert.equal(status, 'succeeded', `прогон: ${status} ${detail.run.error ?? ''}\n${last.log()}`)
    assert.deepEqual(detail.steps.map((s) => s.status), Array(8).fill('succeeded'))
    assert.deepEqual(await outDir('хаос'), FILES.map((f) => f.replace('.png', '__fake-cmd-kids.png')), 'файлов восемь: ни -2, ни временных')
    // Ровно один законченный запуск на шаг: остальные попытки — брошенные (сторож записал abandoned) и пересчитаны.
    const finished = attempts(run.id).map(doneOf).filter((d) => d && !d.abandoned && d.code === 0)
    assert.equal(finished.length, 8, 'законченных запусков восемь')
    // Карта работала и в брошенных попытках — это списано тоже: ровно секунды из записей сторожа, вверх до целой.
    const charged = attempts(run.id).map(doneOf).filter((d) => d !== null).reduce((a, d) => a + Math.ceil(d.seconds), 0)
    assert.equal(detail.run.spentCredits, charged, 'списано столько, сколько записал сторож')
    assert.deepEqual(await survivors(run.id), [])
    // Убийства приходились и на счёт программы, а не только на запуск воркера: столько программ сторож гасил посреди работы.
    const cut = attempts(run.id).map(doneOf).filter((d) => d?.abandoned && d.seconds > 0).length
    assert.ok(cut >= 5, `программ, погашенных посреди счёта: ${cut}`)
    t.diagnostic(`убийств: ${KILLS}, попыток: ${attempts(run.id).length}, законченных: ${finished.length}, погашено посреди счёта: ${cut}, списано: ${detail.run.spentCredits}`)
  } finally {
    await comfy.close()
  }
})

test('Стоп через API, воркер — отдельный процесс: requestCancel доходит до программы', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 5 })
  try {
    await clearLive()
    const run = await createRun(db.pool, pipe('fake-cmd-kids'), { pipelineId: 'fake-cmd-kids', params: { mode: 'hang' }, items: ['a.png'], save: { dir: 'стоп-api' } }, 600)
    const w = startWorker(env({ DATABASE_URL: db.url, COMFY_URL: comfy.url, EXECUTOR_NAME: `стоп-${process.pid}`, COMFY_POLL_MS: '10' }), 'стоп')
    assert.equal(await w.claimed, true)
    while (pidsOf(run.id).length < 2) await sleep(50)
    await requestCancel(db.pool, run.id)
    const until = Date.now() + 20_000
    let status = ''
    while (Date.now() < until) {
      status = (await getRun(db.pool, run.id))!.run.status
      if (status === 'cancelled') break
      await sleep(50)
    }
    w.child.kill('SIGTERM')
    await w.exited
    assert.equal(status, 'cancelled', w.log())
    assert.deepEqual(await survivors(run.id), [])
  } finally {
    await comfy.close()
  }
})
