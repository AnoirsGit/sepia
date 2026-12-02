// Шаг 1б: исполнитель прогона на подставном ComfyUI. Настоящая карта в тестах не участвует.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun, buildWorkflow } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

// Картинка 1×1 PNG: чтобы размер результата читался по-настоящему.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/** Подставной ComfyUI: принимает файлы и графы, «считает» каждый граф за `ms`, отдаёт PNG. */
async function fakeComfyRun(opts: { ms?: number; fail?: boolean } = {}) {
  const prompts: Array<{ id: string; prompt: any }> = []
  const done = new Map<string, number>() // prompt_id → когда «досчитается»
  let n = 0
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const url = new URL(req.url!, 'http://x')
    const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (url.pathname === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png'
      return json(200, { name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      const id = `p${++n}`
      prompts.push({ id, prompt: JSON.parse(body.toString()).prompt })
      done.set(id, Date.now() + (opts.ms ?? 30))
      return json(200, { prompt_id: id })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice(9)
      const at = done.get(id)
      if (!at || Date.now() < at) return json(200, {}) // ещё считается — в истории нет
      const status = opts.fail
        ? { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'нет памяти карты' }]] }
        : { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: at - 2500 }], ['execution_success', { timestamp: at }]] }
      const graph = prompts.find((p) => p.id === id)!.prompt
      const [saveId, save] = Object.entries<any>(graph).find(([, n]) => n.class_type === 'SaveImage')! // у пайплайнов номер ноды «Save» разный
      const prefix = save.inputs.filename_prefix
      return json(200, { [id]: { status, outputs: { [saveId]: { images: [{ filename: `${id}.png`, subfolder: prefix, type: 'output' }] } } } })
    }
    if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(PNG) }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { url, prompts, close: () => new Promise<void>((r) => server.close(() => r())) }
}

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-exec-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png']) await writeFile(join(dataDir, 'uploads', f), PNG)
})
after(async () => { await db?.drop() })

const deps = (comfyUrl: string) => {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl })
  return { pool: db!.pool, config, catalog, comfy: new ComfyClient(comfyUrl, 10) }
}
const upscale = () => catalog.items.get('upscale')!.pipeline

/** Закончить все прогоны, оставшиеся от прошлых тестов: иначе «одна карта — один прогон» их увидит. */
async function clearLive() {
  await db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
}

test('граф шага: файл, вариант и префикс результата подставлены по заголовкам нод', () => {
  const lp = catalog.items.get('upscale')!
  const wf = buildWorkflow(lp, { pipeline: 'upscale', params: {}, items: ['a.png'], vary: null, save: null }, { image: 'sepia/x.png', model: 'RealESRGAN_x2plus.pth' }, 'sepia/r/1')
  assert.equal(wf['1']!.inputs.image, 'sepia/x.png')
  assert.equal(wf['2']!.inputs.model_name, 'RealESRGAN_x2plus.pth')
  assert.equal(wf['4']!.inputs.filename_prefix, 'sepia/r/1')
  assert.equal(lp.workflow['1']!.inputs.image, 'input.png', 'граф пайплайна не испорчен: правится копия')
})

test('два файла × два варианта: четыре шага готовы, файлы лежат под именами из плана, время карты списано', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    const d = deps(comfy.url)
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'], vary: { param: 'model', values: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] }, save: { dir: 'проба' } }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    assert.equal(lease.runId, run.id)
    await executeRun(d, lease, () => true)
    assert.equal(await finish(db.pool, lease, { status: 'succeeded' }), true)

    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded', 'succeeded', 'succeeded'])
    assert.deepEqual(detail.steps.map((s) => s.result!.path), ['проба/a__4x-UltraSharp.png', 'проба/a__RealESRGAN_x2plus.png', 'проба/b__4x-UltraSharp.png', 'проба/b__RealESRGAN_x2plus.png'])
    assert.deepEqual([detail.steps[0]!.result!.width, detail.steps[0]!.result!.gpuSeconds], [1, 2.5])
    assert.equal(detail.run.spentCredits, 12, '4 шага по 2,5 с карты, каждый вверх до 3')
    assert.deepEqual((await readdir(join(dataDir, 'outputs', 'проба'))).sort(), ['a__4x-UltraSharp.png', 'a__RealESRGAN_x2plus.png', 'b__4x-UltraSharp.png', 'b__RealESRGAN_x2plus.png'])
    assert.deepEqual(comfy.prompts.map((p) => p.prompt['2'].inputs.model_name), ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth', '4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'])
    assert.equal(comfy.prompts[0]!.prompt['1'].inputs.image, `sepia/${run.id}-1-image.png`)
    assert.deepEqual(detail.events.map((e) => e.type).filter((x) => x.startsWith('step')), ['step.submitted', 'step.succeeded', 'step.submitted', 'step.succeeded', 'step.submitted', 'step.succeeded', 'step.submitted', 'step.succeeded'])
  } finally {
    await comfy.close()
  }
})

test('НАИВНОСТЬ ШАГА 1б: воркер умер после «поставил» — следующий ставит ту же картинку второй раз', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ ms: 200 })
  try {
    const d = deps(comfy.url)
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] }, 600)
    // Первый воркер «умирает», пока карта считает первый шаг: alive() становится false после отправки.
    const first = (await claim(db.pool, 'first', 30, { exclusive: true }))!
    // Воркер «умирает» ровно тогда, когда задача ушла в ComfyUI: дальше аренда считается отнятой.
    // По событию, а не по числу вызовов alive(): счёт вызовов зависел от скорости машины и тест падал под нагрузкой.
    await executeRun(d, first, () => comfy.prompts.length === 0)
    assert.equal(comfy.prompts.length, 1)
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'submitted', 'шаг остался «отправлен»')
    // Аренда кончилась — прогон берёт второй и делает всё, что не «готово», с нуля.
    await db.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [run.id])
    const second = (await claim(db.pool, 'second', 30, { exclusive: true }))!
    assert.equal(second.attempt, 2)
    await executeRun(d, second, () => true)
    // Шагов два, а задач карта получила три: первый файл посчитан дважды. Шаг 2 пути должен сделать здесь 2.
    assert.equal(comfy.prompts.length, 3)
    assert.equal(comfy.prompts.filter((p) => p.prompt['1'].inputs.image.endsWith(`${run.id}-1-image.png`)).length, 2)
  } finally {
    await comfy.close()
  }
})

test('ComfyUI вернул ошибку исполнения — шаг failed с причиной, прогон падает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun({ fail: true })
  try {
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.status, 'failed')
    assert.match(step.error!, /нет памяти карты/)
  } finally {
    await comfy.close()
  }
})

test('одна карта — один прогон: второй воркер не берёт новый прогон, пока первый жив', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const r1 = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
  const r2 = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['b.png'] }, 600)
  const [a, b] = await Promise.all([claim(db.pool, 'w1', 30, { exclusive: true }), claim(db.pool, 'w2', 30, { exclusive: true })])
  const got = [a, b].filter(Boolean)
  assert.equal(got.length, 1, 'взял ровно один из двух одновременных')
  assert.equal(got[0]!.runId, r1.id)
  assert.equal(await claim(db.pool, 'w2', 30, { exclusive: true }), null)
  assert.equal(await finish(db.pool, got[0]!, { status: 'succeeded' }), true)
  assert.equal((await claim(db.pool, 'w2', 30, { exclusive: true }))!.runId, r2.id)
})

test('/results?item= — все готовые результаты одного файла из разных прогонов', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { resultsFor } = await import('../src/runs.ts')
  const found = await resultsFor(db.pool, 'a.png')
  assert.ok(found.length >= 2, `нашлось ${found.length}`)
  assert.ok(found.every((x) => x.step.item === 'a.png' && x.step.result))
  assert.ok(new Set(found.map((x) => x.run.id)).size >= 2, 'из разных прогонов')
})

test('наборы: два набора — два графа с разной инструкцией и силой LoRA, имена файлов — по id набора', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfyRun()
  try {
    const style = catalog.items.get('style-edit')!
    const run = await createRun(db.pool, style.pipeline, { pipelineId: 'style-edit', params: { megapixels: '1' }, items: ['a.png'], vary: { param: 'preset', values: ['photo', 'anime'] }, save: { dir: 'наборы' } }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.deepEqual(detail.steps.map((s) => s.result!.path), ['наборы/a__photo.png', 'наборы/a__anime.png'])
    const [photo, anime] = comfy.prompts.map((x) => x.prompt)
    assert.match(photo['10'].inputs.prompt, /realistic photograph/)
    assert.match(anime['10'].inputs.prompt, /anime/)
    assert.equal(photo['8'].inputs.lora_name, 'qwen/anything2real_2601_A_final_patched.safetensors')
    assert.equal(anime['8'].inputs.lora_name, 'qwen/Qwen-Image-Edit-2511-Anime-2000.safetensors')
    assert.equal(photo['8'].inputs.strength_model, 0.8) // из набора, строка приведена к числу
    assert.equal(anime['8'].inputs.strength_model, 0.9)
    assert.equal(photo['7'].inputs.strength_model, 0.5)
    assert.equal(anime['7'].inputs.strength_model, 0)
  } finally {
    await comfy.close()
  }
})
