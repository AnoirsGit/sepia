// Шаг 3: продолжение после падения воркера (docs/steps/03-resume-after-crash.md).
// Каждый тест — один вопрос: что увидит следующий воркер, если прежний умер именно здесь.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, type Lease } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
const FILES = ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png', 'h.png']
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-resume-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of FILES) await writeFile(join(dataDir, 'uploads', f), PNG)
})
after(async () => { await db?.drop() })

const deps = (comfyUrl: string) => {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl })
  return { pool: db!.pool, config, catalog, comfy: new ComfyClient(comfyUrl, 10) }
}
const upscale = () => catalog.items.get('upscale')!.pipeline
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
/** Аренда прошлого воркера кончилась — прогон берёт следующий. */
async function takeOver(runId: string, owner = 'second'): Promise<Lease> {
  await db!.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [runId])
  return (await claim(db!.pool, owner, 30, { exclusive: true }))!
}
const outDir = (dir: string) => readdir(join(dataDir, 'outputs', dir)).then((x) => x.sort()).catch(() => [] as string[])

/**
 * Довести прогон до «щели»: файл первого шага уже лежит в папке результатов, а запись «шаг готов» не прошла —
 * ровно в этот момент аренду забирает следующий воркер (как если бы первый умер между записью файла и записью в базу).
 */
async function dieInGap(comfy: Awaited<ReturnType<typeof fakeComfyRun>>, save: { dir: string; onTaken?: 'suffix' | 'skip' }) {
  await clearLive()
  const run = await createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'], save }, 600)
  const first = (await claim(db!.pool, 'first', 30, { exclusive: true }))!
  const d = deps(comfy.url)
  const real = d.comfy
  let second: Lease | null = null
  const stolen = Object.assign(Object.create(real), {
    download: async (f: Parameters<ComfyClient['download']>[0]) => { const b = await real.download(f); second = await takeOver(run.id); return b },
  }) as ComfyClient
  await executeRun({ ...d, comfy: stolen }, first, () => true) // alive() врёт «жив»: воркер не знает, что аренды уже нет
  return { run, d, second: second! }
}

test('щель: файл записан, а «шаг готов» — нет. Следующий воркер не считает заново и не плодит файл -2', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 20 })
  try {
    const { run, d, second } = await dieInGap(comfy, { dir: 'щель' })
    assert.deepEqual(await outDir('щель'), ['a__upscale.png'], 'первый воркер успел положить файл')
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'submitted', 'а записать «готов» не успел')

    await executeRun(d, second, () => true)
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.deepEqual(detail.steps.map((s) => s.result!.path), ['щель/a__upscale.png', 'щель/b__upscale.png'])
    assert.deepEqual(await outDir('щель'), ['a__upscale.png', 'b__upscale.png'], 'ни -2, ни временных файлов')
    assert.equal(comfy.prompts.length, 2, 'шагов два — задач в ComfyUI две')
    assert.equal(detail.run.spentCredits, 6, 'списано за два шага по 2,5 с, каждый вверх до 3')
  } finally {
    await comfy.close()
  }
})

test('щель при save.onTaken = skip: свой же файл с прошлой попытки — не «имя занято», шаг готов, а не пропущен', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 20 })
  try {
    const { run, d, second } = await dieInGap(comfy, { dir: 'щель-skip', onTaken: 'skip' })
    await executeRun(d, second, () => true)
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.deepEqual(await outDir('щель-skip'), ['a__upscale.png', 'b__upscale.png'])
  } finally {
    await comfy.close()
  }
})

test('план имён берётся из журнала: часы в шаблоне не «переезжают», когда прогон продолжает другой воркер', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 30 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'], save: { dir: 'часы', pattern: '{name}__{time}' } }, 600)
    const first = (await claim(db.pool, 'first', 30, { exclusive: true }))!
    const d = deps(comfy.url)
    // Первый воркер начал в 10:00 и умер, когда первая задача ушла в ComfyUI.
    await executeRun({ ...d, now: () => new Date(2026, 11, 4, 10, 0) }, first, () => comfy.prompts.length === 0)
    const second = await takeOver(run.id)
    // Второй продолжает в 10:07: имена — из плана первого, а не по новым часам.
    await executeRun({ ...d, now: () => new Date(2026, 11, 4, 10, 7) }, second, () => true)
    assert.deepEqual(await outDir('часы'), ['a__10-00.png', 'b__10-00.png'])
    const detail = (await getRun(db.pool, run.id))!
    assert.equal(detail.events.filter((e) => e.type === 'run.planned').length, 1, 'план записан один раз')
  } finally {
    await comfy.close()
  }
})

test('шаг плана (seq 0) — запись журнала, а не работа карты: в списке шагов и в счётчиках его нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 10 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'], save: { dir: 'счёт' } }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(deps(comfy.url), lease, () => true)
    const { rows } = await db.pool.query<{ kind: string; status: string; result: { files: Array<{ path: string }> } }>('SELECT kind, status, result FROM steps WHERE run_id = $1 AND seq = 0', [run.id])
    assert.deepEqual([rows[0]?.kind, rows[0]?.status], ['plan', 'succeeded'])
    assert.deepEqual(rows[0]!.result.files.map((f) => f.path), ['счёт/a__upscale.png', 'счёт/b__upscale.png'])
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.seq), [1, 2])
    assert.deepEqual([detail.run.steps, detail.run.doneSteps], [2, 2])
  } finally {
    await comfy.close()
  }
})

test('журнал не сходится с кодом (вид шага другой) — прогон останавливается, а не подставляет чужой результат', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 10 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    await db.pool.query("UPDATE steps SET kind = 'assemble' WHERE run_id = $1 AND seq = 1", [run.id])
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /шаг 1: в журнале assemble, в коде generate/)
    assert.equal(comfy.prompts.length, 0, 'в ComfyUI ничего не ушло')
  } finally {
    await comfy.close()
  }
})

test('один шаг упал у ComfyUI — готовые не теряются: остальные шаги сделаны, прогон падает с числом упавших', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 10 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png', 'c.png'], save: { dir: 'один-упал' } }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    const d = deps(comfy.url)
    const real = d.comfy
    // Упасть должен второй шаг: заряжаем сбой перед его отправкой — на обе попытки (шаг 13з: ошибку исполнения
    // повторяют один раз с теми же параметрами, так что одной упавшей задачи для упавшего шага уже мало).
    const failSecond = Object.assign(Object.create(real), {
      submit: async (...a: Parameters<ComfyClient['submit']>) => { if (comfy.prompts.length === 1) comfy.flags.failNext = 2; return real.submit(...a) },
    }) as ComfyClient
    await assert.rejects(executeRun({ ...d, comfy: failSecond }, lease, () => true), /упало шагов: 1 из 3/)
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'failed', 'succeeded'])
    assert.deepEqual(await outDir('один-упал'), ['a__upscale.png', 'c__upscale.png'])
    assert.equal(comfy.prompts.length, 4, 'упавший шаг попробован дважды, готовые — по разу')
    // Упавший шаг тоже списан: карта считала каждую попытку 2,5 с до ошибки (шаг 6; раньше упавший шаг был бесплатным).
    assert.equal(detail.run.spentCredits, 12, 'два готовых по 3 и две упавшие попытки по 3')
    assert.equal(detail.steps[1]!.failure, 'execution_error')
  } finally {
    await comfy.close()
  }
})

// ——— настоящие kill -9 ———

const WORKER = new URL('../src/worker-main.ts', import.meta.url).pathname
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Запустить воркер отдельным процессом и дождаться, пока он возьмёт прогон (или сам выйдет). */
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

test('ШАГ 3: прогон из восьми шагов, воркер убит kill -9 сорок раз в случайные моменты — 8 задач в ComfyUI, списано за 8, файлов 8', { timeout: 180_000 }, async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 5 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: FILES, save: { dir: 'хаос' } }, 600)
    const env = {
      DATABASE_URL: db.url, COMFY_URL: comfy.url, DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines,
      MINE_PIPELINES_DIR: join(dataDir, 'нет-своих'), SEPIA_ROOTS: join(dataDir, 'нет-roots.json'),
      EXECUTOR_NAME: `хаос-${process.pid}`, // строки gate с таким именем нет: готовность воркер спрашивает у ComfyUI напрямую
      COMFY_POLL_MS: '10',
    }
    // Одна задача ComfyUI «длится» пять жизней воркера: на восемь шагов — сорок убийств, сколько бы ни тянула машина.
    comfy.flags.needTicks = 5
    const KILLS = 40
    let killedMidRun = 0
    for (let k = 1; k <= KILLS; k++) {
      const w = startWorker(env, `жертва-${k}`)
      assert.equal(await w.claimed, true, `воркер ${k} не взял прогон:\n${w.log()}`)
      await sleep(Math.random() * 80) // случайный момент: сверка, отправка, ожидание, скачивание, запись файла, запись шага
      w.child.kill('SIGKILL')
      await w.exited
      comfy.tick()
      const { rows } = await db.pool.query<{ status: string }>('SELECT status FROM runs WHERE id = $1', [run.id])
      if (rows[0]!.status === 'running') killedMidRun++
      // Не ждём, пока аренда мёртвого истечёт сама (30 с): переводим её часы назад.
      await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1 AND status = 'running'", [run.id])
    }
    assert.equal(killedMidRun, KILLS, 'все сорок убийств пришлись на идущий прогон')
    // Дальше не убиваем: последний воркер доводит прогон до конца.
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

    const detail = (await getRun(db.pool, run.id))!
    assert.equal(status, 'succeeded', `прогон: ${status} ${detail.run.error ?? ''}\n${last.log()}`)
    assert.deepEqual(detail.steps.map((s) => s.status), Array(8).fill('succeeded'))
    assert.equal(comfy.prompts.length, 8, `задач в ComfyUI: ${comfy.prompts.length}`)
    assert.equal(new Set(comfy.prompts.map((p) => p.id)).size, 8, 'все номера задач разные')
    assert.equal(detail.run.spentCredits, 24, 'списано ровно за 8 шагов (по 2,5 с, вверх до 3)')
    assert.deepEqual(await outDir('хаос'), FILES.map((f) => f.replace('.png', '__upscale.png')), 'файлов восемь: ни -2, ни временных')
    assert.equal(detail.run.attempt, KILLS + 1, 'прогон брали 41 раз')
    t.diagnostic(`убийств: ${KILLS}, задач в ComfyUI: ${comfy.prompts.length}, списано: ${detail.run.spentCredits}, отправок по шагам: ${(await db.pool.query<{ submissions: number }>('SELECT submissions FROM steps WHERE run_id = $1 AND seq > 0 ORDER BY seq', [run.id])).rows.map((r) => r.submissions).join(' ')}`)
  } finally {
    await comfy.close()
  }
})
