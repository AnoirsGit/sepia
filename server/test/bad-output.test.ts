// Шаг 13в, приёмка (docs/steps/13c-output-check.md): ComfyUI говорит «готово», а файл не тот — шаг `failed` с
// `bad_output`, а не `succeeded`. Повтор с новым сидом — ровно один, и падение воркера посреди повтора не даёт дубля.
// Подставной ComfyUI отдаёт то, что велит тест (`comfy.output`). Регрессия проверяет итог: статус и вид сбоя шага,
// сколько задач получил ComfyUI, сколько списано, что лежит в папке результатов.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { grayPng, repoPipelines, texture } from './helpers.ts'
import { fakeComfyRun } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
const ff = (...args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args])

before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-bad-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'in.png'), grayPng(32, 24, texture)) // снимок 32×24 с деталями
  if (!hasFfmpeg) return
  ff('-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', join(dataDir, 'uploads', 'in.mp4'))
  const up = ['-vf', 'scale=128:96:flags=neighbor,noise=alls=40:allf=t', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']
  ff('-i', join(dataDir, 'uploads', 'in.mp4'), ...up, join(dataDir, 'good.mp4'))
  ff('-i', join(dataDir, 'uploads', 'in.mp4'), '-t', '1', ...up, join(dataDir, 'short.mp4'))
})
after(async () => { await db?.drop() })

const deps = (comfyUrl: string) => ({
  pool: db!.pool, catalog, comfy: new ComfyClient(comfyUrl, 10),
  config: loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl }),
})
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const newRun = async (pipelineId: string, item: string, dir: string) => {
  await clearLive()
  return createRun(db!.pool, catalog.items.get(pipelineId)!.pipeline, { pipelineId, params: {}, items: [item], save: { dir } }, 600)
}
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
/** Прогнать прогон до конца одним воркером и записать итог, как это делает worker.ts. */
async function runToEnd(url: string) {
  const lease = await take()
  try {
    await executeRun(deps(url), lease, () => true)
    await finish(db!.pool, lease, { status: 'succeeded' })
  } catch (e) {
    await finish(db!.pool, lease, { status: 'failed', error: e instanceof Error ? e.message : String(e) })
  }
}
const black = grayPng(128, 96, () => 0)
/** Годный результат: вчетверо больше входа и с деталями, которых во входе нет. */
const good = grayPng(128, 96, (x, y) => texture(Math.floor(x / 4), Math.floor(y / 4)) + ((x + y) % 2 ? 30 : -30))

test('апскейл: чёрная картинка, пустой файл, не тот размер, растянутая копия входа — каждый шаг failed с bad_output; у апскейла нет сида — повтора нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  const comfy = await fakeComfyRun()
  try {
    const cases: Array<[string, Buffer, RegExp]> = [
      ['чёрная', black, /чёрный/],
      ['пустой', Buffer.alloc(0), /пустой: 0 байт/],
      ['размер', grayPng(100, 100, texture), /100×100/],
      ['копия', grayPng(128, 96, (x, y) => texture(Math.floor(x / 4), Math.floor(y / 4))), /растянутый вход/],
    ]
    const pool = db.pool
    for (const [dir, bytes, why] of cases) {
      comfy.output = () => bytes
      const before = comfy.prompts.length
      const run = await newRun('upscale', 'in.png', dir)
      await runToEnd(comfy.url)
      const d = (await getRun(pool, run.id))!
      assert.equal(d.run.status, 'failed', dir)
      assert.equal(d.steps[0]!.status, 'failed', dir)
      assert.equal(d.steps[0]!.failure, 'bad_output', dir)
      assert.match(d.steps[0]!.error!, why, dir)
      assert.equal(comfy.prompts.length - before, 1, `${dir}: задача одна — сида у апскейла нет, повторять нечем`)
      assert.equal(d.run.spentCredits, 3, `${dir}: карта считала 2,5 с — списано 3`)
      assert.equal(existsSync(join(dataDir, 'outputs', dir)), false, `${dir}: плохой файл в папку результатов не лёг`)
      const ev = d.events.find((e) => e.type === 'step.failed')!
      assert.deepEqual([ev.payload.failure, ev.payload.gpuSeconds], ['bad_output', 2.5])
    }
  } finally {
    await comfy.close()
  }
})

test('годный апскейл проходит: шаг succeeded, файл лёг, размер — вчетверо больше входа', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  const comfy = await fakeComfyRun()
  comfy.output = () => good
  try {
    const run = await newRun('upscale', 'in.png', 'годный')
    await runToEnd(comfy.url)
    const d = (await getRun(db.pool, run.id))!
    assert.deepEqual([d.run.status, d.steps[0]!.status, d.steps[0]!.result!.width, d.steps[0]!.result!.height], ['succeeded', 'succeeded', 128, 96])
    assert.deepEqual(await readFile(join(dataDir, 'outputs', d.steps[0]!.result!.path)), good)
  } finally {
    await comfy.close()
  }
})

test('апскейл видео: видео короче входа — bad_output; видео той же длины проходит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  await mkdir(join(dataDir, 'uploads'), { recursive: true })
  const comfy = await fakeComfyRun()
  try {
    comfy.output = () => readFileSync(join(dataDir, 'short.mp4'))
    const short = await newRun('upscale-video', 'in.mp4', 'видео-короткое')
    await runToEnd(comfy.url)
    const s = (await getRun(db.pool, short.id))!.steps[0]!
    assert.deepEqual([s.status, s.failure], ['failed', 'bad_output'])
    assert.match(s.error!, /короче входа/)
    comfy.output = () => readFileSync(join(dataDir, 'good.mp4'))
    const fine = await newRun('upscale-video', 'in.mp4', 'видео-годное')
    await runToEnd(comfy.url)
    const g = (await getRun(db.pool, fine.id))!.steps[0]!
    assert.equal(g.status, 'succeeded', g.error ?? '')
    assert.deepEqual([g.result!.width, g.result!.height, g.result!.seconds], [128, 96, 2])
  } finally {
    await comfy.close()
  }
})

/** Сид шага в графе «Смены стиля»: KSampler. */
const seedOf = (prompt: any) => prompt['21'].inputs.seed as number
const promptsOf = (comfy: { prompts: Array<{ id: string; prompt: any }> }, runId: string) => comfy.prompts.filter((p) => String(p.prompt['23'].inputs.filename_prefix).startsWith(`sepia/${runId}/`))

test('повтор с новым сидом: первый выход чёрный, второй годный — шаг succeeded, задач две, сиды разные, событие step.retried одно, списаны обе попытки', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  const comfy = await fakeComfyRun()
  comfy.output = (prompt) => (seedOf(prompt) === 42 ? black : good) // 42 — сид по умолчанию в pipeline.json
  try {
    const run = await newRun('style-edit', 'in.png', 'стиль-повтор')
    await runToEnd(comfy.url)
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded', d.steps[0]!.error ?? '')
    const sent = promptsOf(comfy, run.id)
    assert.equal(sent.length, 2, 'первая задача и один повтор')
    assert.equal(seedOf(sent[0]!.prompt), 42)
    assert.notEqual(seedOf(sent[1]!.prompt), 42, 'повтор — с новым сидом')
    assert.match(sent[1]!.prompt['23'].inputs.filename_prefix, /-r1$/, 'у повтора свой префикс: файл первой попытки его не подменит')
    const retried = d.events.filter((e) => e.type === 'step.retried')
    assert.equal(retried.length, 1)
    assert.match(String(retried[0]!.payload.reason), /чёрный/)
    assert.equal(retried[0]!.payload.seed, seedOf(sent[1]!.prompt))
    assert.equal(d.run.spentCredits, 6, 'плохая попытка тоже считалась на карте: 3 + 3')
    assert.deepEqual(await readFile(join(dataDir, 'outputs', d.steps[0]!.result!.path)), good)
  } finally {
    await comfy.close()
  }
})

test('повтор ровно один: оба выхода плохие — шаг failed с bad_output, задач ровно две', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  const comfy = await fakeComfyRun()
  comfy.output = () => black
  try {
    const run = await newRun('style-edit', 'in.png', 'стиль-оба-плохие')
    await runToEnd(comfy.url)
    const d = (await getRun(db.pool, run.id))!
    assert.deepEqual([d.run.status, d.steps[0]!.status, d.steps[0]!.failure], ['failed', 'failed', 'bad_output'])
    assert.match(d.steps[0]!.error!, /после повтора с новым сидом/)
    assert.equal(promptsOf(comfy, run.id).length, 2)
    assert.equal(d.events.filter((e) => e.type === 'step.retried').length, 1)
    assert.equal(d.run.spentCredits, 6)
  } finally {
    await comfy.close()
  }
})

test('воркер умер посреди повтора — следующий сверяется с ComfyUI и третьей задачи не ставит', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  if (!hasFfmpeg) return t.skip('нет ffmpeg')
  const comfy = await fakeComfyRun({ ms: 100 })
  comfy.output = (prompt) => (seedOf(prompt) === 42 ? black : good)
  try {
    const run = await newRun('style-edit', 'in.png', 'стиль-падение')
    const first = await take()
    // Воркер «умирает» ровно тогда, когда повтор ушёл в ComfyUI: намерение записано, задача у ComfyUI, ответа он не дождался.
    await executeRun(deps(comfy.url), first, () => promptsOf(comfy, run.id).length < 2)
    assert.equal(promptsOf(comfy, run.id).length, 2)
    await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
    const second = (await claim(db.pool, 'второй', 30, { exclusive: true }))!
    assert.equal(second.runId, run.id)
    await executeRun(deps(comfy.url), second, () => true)
    await finish(db.pool, second, { status: 'succeeded' })
    const d = (await getRun(db.pool, run.id))!
    assert.equal(d.steps[0]!.status, 'succeeded', d.steps[0]!.error ?? '')
    assert.equal(promptsOf(comfy, run.id).length, 2, 'дубля нет: второй воркер нашёл повтор у ComfyUI и дождался его')
    assert.equal(d.events.filter((e) => e.type === 'step.retried').length, 1, 'повтор записан один раз')
    assert.equal(d.steps[0]!.providerJobId, promptsOf(comfy, run.id)[1]!.id)
  } finally {
    await comfy.close()
  }
})
