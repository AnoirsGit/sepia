// Шаг 13ж: «картинка → видео» на LTX-2.3 с пресетами камеры (docs/steps/13g-i2v.md). Всё — на подделке ComfyUI:
// настоящую карту тесты не трогают.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { claim, finish } from '../src/lease.ts'
import { createRun, getRun, type RunInput } from '../src/runs.ts'
import { buildWorkflow, executeRun } from '../src/execute.ts'
import { estimateSteps, shapeSteps } from '../src/estimate.ts'
import { loadPipelines, type Catalog, type LoadedPipeline, type Workflow } from '../src/pipelines.ts'
import { CAMERA_CLASSES } from '../src/evals.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { repoPipelines, testApp } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-i2v-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

const lp = (): LoadedPipeline => catalog.items.get('i2v-ltx')!
const spec = (name: string) => lp().pipeline.params.find((x) => x.name === name)!
const byTitle = (wf: Workflow, title: string) => Object.entries(wf).find(([, n]) => n._meta?.title === title)!
const CAMERAS = ['static', 'push-in', 'pull-out', 'pan-left', 'pan-right', 'orbit', 'crane-up', 'handheld']
const input = (params: RunInput['params'] = {}, vary: RunInput['vary'] = null): RunInput => ({ pipeline: 'i2v-ltx', params, items: ['a.png'], vary, save: null })

// ── Каталог ───────────────────────────────────────────────────────────────────────────────────────────────────────

test('каталог: i2v-ltx загружается, параметры — по заголовкам нод, у каждой камеры свой скрытый фрагмент', () => {
  assert.deepEqual(catalog.problems, [])
  const p = lp().pipeline
  assert.equal(p.kind, 'video')
  assert.equal(p.task, 'animate')
  assert.deepEqual(p.params.map((x) => [x.name, x.node, x.input]), [
    ['image', 'Input image', 'image'], ['prompt', 'Prompt', 'string_a'], ['camera', 'Prompt', 'string_b'],
    ['seconds', 'Seconds', 'value'], ['resolution', 'Work size', 'megapixels'], ['seed', 'Noise', 'noise_seed'],
  ])
  assert.deepEqual(spec('camera').options, CAMERAS)
  for (const c of CAMERAS) assert.match(String(spec('camera').optionValues![c]), /camera/i, `у «${c}» фрагмент про камеру`)
  assert.equal(new Set(Object.values(spec('camera').optionValues!)).size, CAMERAS.length, 'фрагменты не повторяются')
  assert.deepEqual([spec('seconds').min, spec('seconds').max], [2, 5])
  assert.deepEqual(spec('resolution').options, ['512p', '720p'])
  assert.deepEqual(p.units, ['resolution', 'seconds'])
})

test('evals.json: на каждую камеру — ожидаемый класс из закрытого списка camera-check', () => {
  const ev = lp().evals!.camera!
  assert.equal(ev.param, 'camera')
  assert.equal(ev.firstFrame, true)
  assert.deepEqual(Object.keys(ev.cases).sort(), [...CAMERAS].sort())
  for (const [cam, c] of Object.entries(ev.cases)) {
    assert.ok((CAMERA_CLASSES as readonly string[]).includes(c.expect), `${cam}: класс «${c.expect}» из списка`)
    for (const x of c.alsoOk ?? []) assert.ok((CAMERA_CLASSES as readonly string[]).includes(x), `${cam}: «${x}» из списка`)
  }
  assert.deepEqual(Object.fromEntries(Object.entries(ev.cases).map(([k, c]) => [k, c.expect])), {
    static: 'static', 'push-in': 'zoom-in', 'pull-out': 'zoom-out', 'pan-left': 'pan-left', 'pan-right': 'pan-right',
    orbit: 'orbit', 'crane-up': 'tilt-up', handheld: 'handheld',
  })
  assert.equal(catalog.items.get('upscale')!.evals, undefined, 'нет evals.json — нет ожиданий')
})

// ── Граф шага ─────────────────────────────────────────────────────────────────────────────────────────────────────

test('buildWorkflow: значения ложатся по заголовкам; камера — фрагментом рядом со словами, размер — мегапикселями', () => {
  const words = 'A red fox walks through fresh snow, steam rising from its breath.'
  const wf = buildWorkflow(lp(), input({ prompt: words, seconds: 5, resolution: '720p' }), { image: 'sepia/x.png', camera: 'push-in', seed: 7 }, 'sepia/r/1')
  assert.equal(byTitle(wf, 'Input image')[1].inputs.image, 'sepia/x.png')
  assert.equal(byTitle(wf, 'Noise')[1].inputs.noise_seed, 7)
  assert.equal(byTitle(wf, 'Seconds')[1].inputs.value, 5)
  assert.equal(byTitle(wf, 'Work size')[1].inputs.megapixels, 0.88, 'в граф уходит число из таблицы, а не «720p»')
  const [promptId, prompt] = byTitle(wf, 'Prompt')
  assert.equal(prompt.inputs.string_a, words)
  assert.equal(prompt.inputs.string_b, spec('camera').optionValues!['push-in'])
  assert.deepEqual(byTitle(wf, 'Positive')[1].inputs.text, [promptId, 0], 'кодировщик берёт склейку слов и фрагмента')
  assert.equal(byTitle(wf, 'Save')[1].inputs.filename_prefix, 'sepia/r/1')
  assert.equal(lp().workflow[promptId]!.inputs.string_a, '', 'граф пайплайна не испорчен: правится копия')
})

test('buildWorkflow: без параметров — умолчания: неподвижная камера, 512p, 3 с', () => {
  const wf = buildWorkflow(lp(), input(), { image: 'sepia/x.png' }, 'sepia/r/1')
  assert.equal(byTitle(wf, 'Prompt')[1].inputs.string_b, spec('camera').optionValues!.static)
  assert.equal(byTitle(wf, 'Work size')[1].inputs.megapixels, 0.375)
  assert.equal(byTitle(wf, 'Seconds')[1].inputs.value, 3)
})

// ── Оценка ────────────────────────────────────────────────────────────────────────────────────────────────────────

test('оценка: размер шага — мегапиксели кадра × секунды; без истории — estSeconds в пропорции к умолчаниям', async () => {
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines })
  const units = async (i: RunInput) => (await shapeSteps(config, lp(), i)).map((s) => s.units)
  assert.deepEqual(await units(input()), [0.375 * 3])
  assert.deepEqual(await units(input({ seconds: 5, resolution: '720p' })), [0.88 * 5])
  assert.deepEqual(await units(input({ seconds: 2 }, { param: 'resolution', values: ['512p', '720p'] })), [0.375 * 2, 0.88 * 2], 'сравнение размеров: у каждого шага свой')
  assert.deepEqual(await units(input({}, { param: 'camera', values: ['static', 'orbit'] })), [1.125, 1.125], 'камера на размер не влияет')
  const est = await estimateSteps(null, lp(), await shapeSteps(config, lp(), input({ seconds: 5, resolution: '720p' }, { param: 'seconds', values: [2, 5] })))
  assert.equal(est.basis, 'manifest')
  assert.deepEqual(est.perStep, [Math.ceil(300 * (0.88 * 2) / 1.125), Math.ceil(300 * (0.88 * 5) / 1.125)])
})

test('/quote: 720p × 5 с дороже 512p × 2 с — в той же пропорции, что работа карты', async () => {
  const { app } = await testApp()
  const q = async (params: Record<string, unknown>) => (await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'i2v-ltx', params, items: ['a.png'] } })).json()
  const small = await q({ seconds: 2 })
  const big = await q({ seconds: 5, resolution: '720p' })
  assert.equal(small.seconds, 200)
  assert.equal(big.seconds, Math.ceil(300 * 4.4 / 1.125))
  assert.equal(big.basis, 'manifest')
  const bad = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'i2v-ltx', params: { camera: 'zoom', seconds: 9 }, items: ['a.png'] } })
  assert.equal(bad.statusCode, 400)
  assert.match(bad.json().message, /«zoom» не из списка/)
  assert.match(bad.json().message, /«seconds» больше 5/)
})

// ── Прогон на подделке ComfyUI ────────────────────────────────────────────────────────────────────────────────────

test('пять камер одним сравнением: в ComfyUI ушли пять графов, у каждого слова человека и свой фрагмент; история даёт оценку', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await db.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
  const comfy = await fakeComfyRun()
  try {
    const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url })
    const d = { pool: db.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10) }
    const five = ['static', 'push-in', 'pull-out', 'pan-left', 'orbit']
    const words = 'A lighthouse on a cliff at dusk, waves crashing below.'
    const run = await createRun(db.pool, lp().pipeline, { pipelineId: 'i2v-ltx', params: { prompt: words, seconds: 2 }, items: ['a.png'], vary: { param: 'camera', values: five } }, 100000)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    assert.equal(lease.runId, run.id)
    await executeRun(d, lease, () => true)
    assert.equal(await finish(db.pool, lease, { status: 'succeeded' }), true)

    const detail = (await getRun(db.pool, run.id))!
    assert.deepEqual(detail.steps.map((s) => s.status), five.map(() => 'succeeded'))
    assert.deepEqual(detail.steps.map((s) => s.result!.path), five.map((c) => `a__${c}.mp4`))
    assert.equal(comfy.prompts.length, 5)
    comfy.prompts.forEach(({ prompt }, i) => {
      const [promptId, node] = byTitle(prompt, 'Prompt')
      assert.equal(node.class_type, 'StringConcatenate')
      assert.equal(node.inputs.string_a, words, `шаг ${i + 1}: слова человека как есть`)
      assert.equal(node.inputs.string_b, spec('camera').optionValues![five[i]!], `шаг ${i + 1}: фрагмент камеры «${five[i]}»`)
      assert.equal(node.inputs.delimiter, ' ')
      assert.deepEqual(byTitle(prompt, 'Positive')[1].inputs.text, [promptId, 0])
      assert.equal(byTitle(prompt, 'Seconds')[1].inputs.value, 2)
      assert.equal(byTitle(prompt, 'Input image')[1].inputs.image, `sepia/${run.id}-${i + 1}-image.png`)
    })
    // Шаг записал размер работы: следующая оценка — по своей истории (2,5 с карты на 0,75 «Мп·с» у подделки).
    const { rows } = await db.pool.query<{ est: unknown }>("SELECT result->'est' AS est FROM steps WHERE run_id = $1 AND seq > 0 ORDER BY seq", [run.id])
    assert.deepEqual(rows.map((r) => r.est), five.map(() => ({ units: 0.375 * 2, key: '' })))
    const est = await estimateSteps(db.pool, lp(), await shapeSteps(config, lp(), input({ seconds: 5, resolution: '720p' })))
    assert.equal(est.basis, 'history')
    assert.deepEqual(est.perStep, [Math.ceil((2.5 / 0.75) * 4.4)])
  } finally {
    await comfy.close()
  }
})

// ── Сломанное описание ────────────────────────────────────────────────────────────────────────────────────────────

test('сломанные pipeline.json и evals.json делают пайплайн проблемой с причиной', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-i2v-bad-'))
  const src = JSON.parse(await readFile(join(repoPipelines, 'i2v-ltx', 'pipeline.json'), 'utf8'))
  const evals = JSON.parse(await readFile(join(repoPipelines, 'i2v-ltx', 'evals.json'), 'utf8'))
  const prm = (p: any, name: string) => p.params.find((x: any) => x.name === name)
  const cases: Array<[string, (p: any, e: any) => void, RegExp]> = [
    ['notselect', (p) => (prm(p, 'seconds').optionValues = { 2: 2 }), /optionValues — только у select/],
    ['missing', (p) => delete prm(p, 'camera').optionValues.orbit, /вариант «orbit» без значения/],
    ['extra', (p) => (prm(p, 'camera').optionValues.zoom = 'x'), /«zoom» нет среди вариантов/],
    ['type', (p) => (prm(p, 'resolution').optionValues['720p'] = 'big'), /в графе число/],
    ['unitsname', (p) => (p.units = ['resolution', 'нет']), /units: параметра «нет» нет/],
    ['unitstext', (p) => (p.units = ['camera']), /units: .*«camera».* не число/],
    ['evalsmiss', (_p, e) => delete e.camera.cases.handheld, /evals\.json: нет ожидания для «handheld»/],
    ['evalsextra', (_p, e) => (e.camera.cases.dolly = { expect: 'zoom-in' }), /evals\.json: «dolly» нет среди вариантов/],
    ['evalsclass', (_p, e) => (e.camera.cases.orbit.expect = 'spin'), /evals\.json/],
    ['evalsparam', (_p, e) => (e.camera.param = 'seconds'), /evals\.json: .*«seconds».* select/],
  ]
  for (const [name, mutate] of cases) {
    const p = structuredClone(src)
    const e = structuredClone(evals)
    p.id = name
    delete p.task; delete p.choices // каталог задач здесь ни при чём
    mutate(p, e)
    await mkdir(join(dir, name))
    await writeFile(join(dir, name, 'pipeline.json'), JSON.stringify(p))
    await writeFile(join(dir, name, 'evals.json'), JSON.stringify(e))
    await cp(join(repoPipelines, 'i2v-ltx', 'workflow.api.json'), join(dir, name, 'workflow.api.json'))
  }
  // и целый: без задачи, с теми же файлами — загружается
  const whole = structuredClone(src)
  whole.id = 'whole'
  delete whole.task; delete whole.choices
  await mkdir(join(dir, 'whole'))
  await writeFile(join(dir, 'whole', 'pipeline.json'), JSON.stringify(whole))
  await writeFile(join(dir, 'whole', 'evals.json'), JSON.stringify(evals))
  await cp(join(repoPipelines, 'i2v-ltx', 'workflow.api.json'), join(dir, 'whole', 'workflow.api.json'))

  const c = await loadPipelines(dir)
  assert.deepEqual([...c.items.keys()], ['whole'])
  for (const [name, , re] of cases) {
    const problem = c.problems.find((x) => x.includes(`«${name}»`))
    assert.ok(problem, `«${name}» в проблемах`)
    assert.match(problem!, re)
  }
})
