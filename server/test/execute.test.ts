// Шаг 1б: исполнитель прогона на подставном ComfyUI. Настоящая карта в тестах не участвует.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { mkdtemp, mkdir, writeFile, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish, release } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun, buildWorkflow, outputExts } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

// Картинка 1×1 PNG: чтобы размер результата читался по-настоящему.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/**
 * Подставной ComfyUI: принимает файлы и графы, «считает» каждый граф за `ms`, отдаёт PNG.
 * Как настоящий (server.py v0.46): берёт `prompt_id` от клиента, но дубль по номеру НЕ отсекает — ставит вторую задачу;
 * отвечает на `/api/jobs/{id}`, `/history/{id}`, `/view` (HEAD и GET); файл результата лежит на «диске» и переживает
 * `restart()`, а очередь и история — нет. `dropResponse` — принять задачу и оборвать соединение (ответ потерян).
 */
async function fakeComfyRun(opts: { ms?: number; fail?: boolean } = {}) {
  const prompts: Array<{ id: string; prompt: any }> = []
  const queued = new Map<string, { at: number; prompt: any }>() // в очереди или считается
  const history = new Map<string, any>() // закончено; стирается restart()
  const disk = new Set<string>() // «subfolder/filename» в output; перезапуск не стирает
  const flags = { dropResponse: 0, ms: opts.ms ?? 30 }
  const bad = { on: false } // отдавать вместо PNG мусор: файл дописан не до конца
  let n = 0
  const settle = () => {
    for (const [id, q] of [...queued]) {
      if (Date.now() < q.at) continue
      queued.delete(id)
      const [saveId, save] = Object.entries<any>(q.prompt).find(([, x]) => x.class_type === 'SaveImage')! // у пайплайнов номер ноды «Save» разный
      const prefix: string = save.inputs.filename_prefix
      const subfolder = prefix.slice(0, prefix.lastIndexOf('/'))
      const filename = `${prefix.slice(prefix.lastIndexOf('/') + 1)}_00001_.png`
      const status = opts.fail
        ? { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'нет памяти карты' }]] }
        : { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: q.at - 2500 }], ['execution_success', { timestamp: q.at }]] }
      if (!opts.fail) disk.add(`${subfolder}/${filename}`)
      history.set(id, { status, outputs: { [saveId]: { images: [{ filename, subfolder, type: 'output' }] } } })
    }
  }
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const url = new URL(req.url!, 'http://x')
    const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    settle()
    if (url.pathname === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png'
      return json(200, { name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      const parsed = JSON.parse(body.toString())
      const id: string = parsed.prompt_id ?? `p${++n}`
      prompts.push({ id, prompt: parsed.prompt }) // одинаковый id — вторая запись: ComfyUI дубль не отсекает
      queued.set(id, { at: Date.now() + flags.ms, prompt: parsed.prompt })
      if (flags.dropResponse > 0) { flags.dropResponse--; return req.socket.destroy() } // принял, а ответ не дошёл
      return json(200, { prompt_id: id })
    }
    if (url.pathname.startsWith('/api/jobs/')) {
      const id = url.pathname.slice(10)
      const h = history.get(id)
      if (h) return json(200, { id, status: h.status.status_str === 'error' ? 'failed' : 'completed' })
      const q = queued.get(id)
      if (q) return json(200, { id, status: 'pending' })
      return json(404, { error: 'Job not found' })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice(9)
      return json(200, history.has(id) ? { [id]: history.get(id) } : {}) // ещё считается или забыта — в истории нет
    }
    if (url.pathname === '/view') {
      const key = `${url.searchParams.get('subfolder')}/${url.searchParams.get('filename')}`
      if (!disk.has(key)) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(req.method === 'HEAD' ? undefined : bad.on ? Buffer.from('обрыв') : PNG)
    }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url, prompts, disk, flags,
    set corrupt(v: boolean) { bad.on = v },
    /** Перезапуск ComfyUI: очередь и история пропали, файлы на диске остались. */
    restart: () => { settle(); queued.clear(); history.clear() },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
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

/** Прогон из двух файлов, который взял воркер `first`; общий запуск для тестов шага 2. */
async function twoStepRun(comfy: Awaited<ReturnType<typeof fakeComfyRun>>) {
  await clearLive()
  const run = await createRun(db!.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] }, 600)
  const first = (await claim(db!.pool, 'first', 30, { exclusive: true }))!
  return { run, first, d: deps(comfy.url) }
}
/** Аренда прошлого воркера кончилась — прогон берёт следующий. */
async function takeOver(runId: string, owner = 'second') {
  await db!.pool.query("UPDATE runs SET lease_until = now() - interval '1 second' WHERE id = $1", [runId])
  return (await claim(db!.pool, owner, 30, { exclusive: true }))!
}
const generationsOf = (comfy: { prompts: Array<{ prompt: any }> }, runId: string, seq: number) =>
  comfy.prompts.filter((p) => p.prompt['1'].inputs.image.endsWith(`${runId}-${seq}-image.png`)).length

test('ШАГ 2: воркер умер после «поставил» — следующий видит задачу в ComfyUI и не ставит вторую: 2 шага — 2 задачи', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 200 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    // Воркер «умирает» ровно тогда, когда задача ушла в ComfyUI (по событию, а не по числу вызовов alive(): оно зависело от скорости машины).
    await executeRun(d, first, () => comfy.prompts.length === 0)
    assert.equal(comfy.prompts.length, 1)
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'submitted', 'шаг остался «отправлен»')
    const second = await takeOver(run.id)
    assert.equal(second.attempt, 2)
    await executeRun(d, second, () => true)
    assert.equal(comfy.prompts.length, 2, 'шагов два — и задач две')
    assert.equal(generationsOf(comfy, run.id, 1), 1)
    const steps = (await getRun(db.pool, run.id))!.steps
    assert.deepEqual(steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.equal(steps[0]!.providerJobId, comfy.prompts[0]!.id, 'номер задачи в базе — тот, что ушёл в ComfyUI (UUID из ключа шага)')
    assert.match(comfy.prompts[0]!.id, /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/)
  } finally {
    await comfy.close()
  }
})

test('ШАГ 2: ответ на POST /prompt потерян, задача в очереди — повторный заход сверяется и не ставит вторую', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 100 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    comfy.flags.dropResponse = 1 // принял первую задачу, а соединение оборвал
    await assert.rejects(executeRun(d, first, () => true), ComfyUnreachable) // связи нет → воркер отпустит прогон (1в)
    assert.equal(comfy.prompts.length, 1)
    const mid = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(mid.status, 'submitting', 'намерение записано до вызова, «отправлен» записать не успели')
    assert.ok(mid.providerJobId, 'номер задачи уже в базе')
    assert.equal(await release(db.pool, first, 'нет связи'), true)
    const again = (await claim(db.pool, 'again', 30, { exclusive: true }))!
    await executeRun(d, again, () => true)
    assert.equal(comfy.prompts.length, 2, 'вторая задача — это шаг 2, а не повтор шага 1')
    assert.equal(generationsOf(comfy, run.id, 1), 1)
    assert.deepEqual((await getRun(db.pool, run.id))!.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.ok((await getRun(db.pool, run.id))!.events.some((e) => e.type === 'step.reconciled'), 'в журнале видно, что сверка нашла задачу')
  } finally {
    await comfy.close()
  }
})

test('ШАГ 2: ComfyUI перезапустили, файла результата нет — отправка заново, номер новый, счётчик 2', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 300 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    await executeRun(d, first, () => comfy.prompts.length === 0) // задача ушла и считается
    const oldId = comfy.prompts[0]!.id
    comfy.restart() // очередь и история пропали, файла нет
    const second = await takeOver(run.id)
    await executeRun(d, second, () => true)
    assert.equal(generationsOf(comfy, run.id, 1), 2, 'первая задача пропала со всем перезапуском: пересчёт — не дубль, а единственная генерация')
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.status, 'succeeded')
    assert.notEqual(step.providerJobId, oldId, 'новый номер из счётчика 2')
    const { rows } = await db.pool.query('SELECT submissions FROM steps WHERE run_id = $1 AND seq = 1', [run.id])
    assert.equal(rows[0].submissions, 2)
  } finally {
    await comfy.close()
  }
})

test('ШАГ 2: ComfyUI перезапустили, но файл результата уже лежит — не считаем заново, забираем файл', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 20 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    // Воркер умер, пока ComfyUI считал; ComfyUI досчитал (файл на диске), и его перезапустили: истории нет, файл есть.
    await executeRun(d, first, () => comfy.prompts.length === 0)
    await new Promise((r) => setTimeout(r, 60))
    comfy.restart()
    assert.equal(comfy.disk.size, 1, 'файл первого шага лежит в output')
    const second = await takeOver(run.id)
    await executeRun(d, second, () => true)
    assert.equal(generationsOf(comfy, run.id, 1), 1, 'первый шаг не пересчитан')
    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), ['succeeded', 'succeeded'])
    assert.equal(detail.steps[0]!.result!.gpuSeconds, 0, 'время карты неизвестно — история пропала')
    assert.ok(detail.events.some((e) => e.type === 'step.succeeded' && (e.payload as any).recovered === true))
  } finally {
    await comfy.close()
  }
})

test('ШАГ 2: файл в output есть, но битый — шаг unknown с причиной, прогон падает, повторный заход шаг не трогает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 20 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    await executeRun(d, first, () => comfy.prompts.length === 0)
    await new Promise((r) => setTimeout(r, 60))
    comfy.restart()
    comfy.corrupt = true
    const second = await takeOver(run.id)
    await assert.rejects(executeRun(d, second, () => true), /неизвестным исходом: 1/)
    const step = (await getRun(db.pool, run.id))!.steps[0]!
    assert.equal(step.status, 'unknown')
    assert.match(step.error!, /не открывается как картинка/)
    assert.equal(generationsOf(comfy, run.id, 1), 1, 'и здесь заново не посчитано')
    const n = comfy.prompts.length
    const third = await takeOver(run.id, 'third')
    await assert.rejects(executeRun(d, third, () => true), /неизвестным исходом: 1/)
    assert.equal(comfy.prompts.length, n, 'unknown сам не повторяется')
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

test('потеря аренды: запись шага не прошла — воркер останавливается сразу, а не ведёт устаревший список шагов', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 50 })
  try {
    const { run, first, d } = await twoStepRun(comfy)
    const logs: string[] = []
    const real = d.comfy
    // Сразу после отправки первого шага аренду перехватывает другой воркер: запись «submitted» первого пройти не может.
    const comfyTaken = Object.assign(Object.create(real), {
      submit: async (...a: Parameters<ComfyClient['submit']>) => { const r = await real.submit(...a); await takeOver(run.id); return r },
    }) as ComfyClient
    await executeRun({ ...d, comfy: comfyTaken, log: (m) => logs.push(m) }, first, () => true)
    assert.ok(logs.some((m) => /аренда прогона потеряна/.test(m)), 'остановка названа словами: ' + logs.join('|'))
    assert.equal(comfy.prompts.length, 1, 'второй шаг не тронут')
  } finally {
    await comfy.close()
  }
})

test('потеря аренды после скачивания: в папку результатов ничего не пишется (нет осиротевшего -2)', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const comfy = await fakeComfyRun({ ms: 30 })
  try {
    await clearLive()
    const run = await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'], save: { dir: 'сирота' } }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    let lost = false
    const d = deps(comfy.url)
    const real = d.comfy
    const dl = Object.assign(Object.create(real), { download: async (f: Parameters<ComfyClient['download']>[0]) => { const b = await real.download(f); lost = true; return b } }) as ComfyClient
    await executeRun({ ...d, comfy: dl }, lease, () => !lost)
    assert.deepEqual(await readdir(join(dataDir, 'outputs', 'сирота')).catch(() => []), [], 'файл не записан')
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'submitted', 'шаг остался не завершённым')
  } finally {
    await comfy.close()
  }
})

test('расширение результата берётся по выходной ноде пайплайна, а не по любой ноде сохранения', async () => {
  const lp = structuredClone(catalog.items.get('upscale')!)
  const wf = structuredClone(lp.workflow)
  const outTitle = lp.pipeline.output.node
  const outNode = Object.values(wf).find((n) => n._meta?.title === outTitle)!
  assert.deepEqual(outputExts(lp, wf), ['png'])
  // В графе появилась ещё одна нода сохранения видео — раньше из-за неё ждали бы mp4 только при отсутствии SaveImage.
  wf['990'] = { class_type: 'SaveVideo', inputs: {}, _meta: { title: 'Другой' } } as never
  assert.deepEqual(outputExts(lp, wf), ['png'])
  outNode.class_type = 'VHS_VideoCombine'
  outNode.inputs.format = 'video/webm'
  assert.deepEqual(outputExts(lp, wf), ['webm'])
  outNode.inputs.format = 'video/h264-mp4'
  assert.deepEqual(outputExts(lp, wf), ['mp4'])
  outNode.inputs.format = 'image/gif'
  assert.deepEqual(outputExts(lp, wf), ['gif'])
  outNode.class_type = 'SaveAnimatedWEBP'
  assert.deepEqual(outputExts(lp, wf), ['webp'])
  outNode.class_type = 'Незнакомая'
  assert.equal(outputExts(lp, wf), null)
})
