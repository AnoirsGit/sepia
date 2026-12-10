// Шаг 13j: «смена кадра» — расчёт полей (чистая функция), пайплайн в каталоге, подстановка в граф на подделке ComfyUI.
import assert from 'node:assert/strict'
import { test, before, after } from 'node:test'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ANCHORS, ASPECTS, padFor } from '../../shared/reframe.ts'
import { claim, finish } from '../src/lease.ts'
import { createRun } from '../src/runs.ts'
import { executeRun, buildWorkflow } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { repoPipelines, wholePng } from './helpers.ts'
import { fakeComfyRun } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const ratio = (a: string) => Number(a.split(':')[0]) / Number(a.split(':')[1])

test('padFor: точные размеры 1920×1080 → 9:16, якорь по умолчанию — центр', () => {
  assert.deepEqual(padFor(1920, 1080, '9:16', 'center'), { left: 0, top: 1172, right: 0, bottom: 1172, width: 1920, height: 3424 })
  assert.deepEqual(padFor(1920, 1080, '9:16', 'top'), { left: 0, top: 0, right: 0, bottom: 2344, width: 1920, height: 3424 })
  assert.deepEqual(padFor(1920, 1080, '9:16', 'bottom'), { left: 0, top: 2344, right: 0, bottom: 0, width: 1920, height: 3424 })
})

test('padFor: вертикаль → 16:9 доращивает по бокам; якорь left/right', () => {
  assert.deepEqual(padFor(1080, 1920, '16:9', 'center'), { left: 1172, top: 0, right: 1172, bottom: 0, width: 3424, height: 1920 })
  assert.deepEqual(padFor(1080, 1920, '16:9', 'left'), { left: 0, top: 0, right: 2344, bottom: 0, width: 3424, height: 1920 })
  assert.deepEqual(padFor(1080, 1920, '16:9', 'right'), { left: 2344, top: 0, right: 0, bottom: 0, width: 3424, height: 1920 })
})

test('padFor: якорь не по той оси — центр по этой оси (top у горизонтального расширения)', () => {
  const a = padFor(1080, 1920, '16:9', 'top')
  assert.equal(a.top, 0)
  assert.equal(a.bottom, 0)
  assert.equal(a.left + a.right, a.width - 1080)
  assert.ok(Math.abs(a.left - a.right) <= 1)
})

test('padFor: все пропорции × все якоря × разные входы — кратность 16, оригинал целиком внутри, поля неотрицательны', () => {
  const inputs: Array<[number, number]> = [[1920, 1080], [1080, 1920], [1000, 1000], [777, 513], [1024, 1024], [3840, 2160], [640, 480]]
  for (const [w, h] of inputs) for (const aspect of ASPECTS) for (const anchor of ANCHORS) {
    const p = padFor(w, h, aspect, anchor)
    const at = `${w}×${h} ${aspect} ${anchor}`
    assert.equal(p.width % 16, 0, at); assert.equal(p.height % 16, 0, at)
    assert.equal(p.left + w + p.right, p.width, at); assert.equal(p.top + h + p.bottom, p.height, at)
    for (const v of [p.left, p.top, p.right, p.bottom]) assert.ok(Number.isInteger(v) && v >= 0, at)
    // пропорция холста — в пределах округления до 16 пикселей
    assert.ok(Math.abs(p.width / p.height - ratio(aspect)) < 16 / Math.min(p.width, p.height) * 1.5, `${at}: ${p.width}×${p.height}`)
  }
})

test('padFor: 1:1: 1024 уже кратно 16, 1000 доращивается до 1008', () => {
  assert.deepEqual(padFor(1024, 1024, '1:1', 'center'), { left: 0, top: 0, right: 0, bottom: 0, width: 1024, height: 1024 })
  assert.deepEqual(padFor(1000, 1000, '1:1', 'center'), { left: 4, top: 4, right: 4, bottom: 4, width: 1008, height: 1008 })
})

test('padFor: неизвестная пропорция или якорь — ошибка, а не молчаливый центр', () => {
  assert.throws(() => padFor(100, 100, '3:2' as never, 'center'), /пропорц/)
  assert.throws(() => padFor(100, 100, '1:1', 'diag' as never), /якор/)
  assert.throws(() => padFor(0, 100, '1:1', 'center'), /размер/)
})

test('пайплайн reframe: в каталоге, без проблем; параметры из задачи; промпт по умолчанию — «продолжи сцену»', async () => {
  const catalog = await loadPipelines(repoPipelines)
  assert.deepEqual(catalog.problems, [])
  const p = catalog.items.get('reframe')!.pipeline
  assert.deepEqual(p.params.map((x) => x.name).sort(), ['anchor', 'aspect', 'image', 'model', 'prompt', 'seed', 'text_encoder', 'vae'].sort())
  assert.deepEqual(p.params.find((x) => x.name === 'aspect')!.options, [...ASPECTS])
  assert.deepEqual(p.params.find((x) => x.name === 'anchor')!.options, [...ANCHORS])
  assert.match(String(p.params.find((x) => x.name === 'prompt')!.default), /same light|тот же свет|natural/i)
  assert.deepEqual(p.pad, { image: 'image', aspect: 'aspect', anchor: 'anchor', node: 'Pad canvas' })
})

test('buildWorkflow: поля холста попадают в ноду «Pad canvas», исходный граф цел', async () => {
  const catalog = await loadPipelines(repoPipelines)
  const lp = catalog.items.get('reframe')!
  const pad = padFor(1920, 1080, '9:16', 'top')
  const wf = buildWorkflow(lp, { pipeline: 'reframe', params: {}, items: ['a.png'], vary: null, save: null }, { image: 'sepia/a.png', 'pad.left': pad.left, 'pad.top': pad.top, 'pad.right': pad.right, 'pad.bottom': pad.bottom, seed: 5 }, 'sepia/r/1')
  const node = Object.values(wf).find((n) => n._meta?.title === 'Pad canvas')!
  assert.deepEqual([node.inputs.left, node.inputs.top, node.inputs.right, node.inputs.bottom], [0, 0, 0, 2344])
  assert.equal(Object.values(lp.workflow).find((n) => n._meta?.title === 'Pad canvas')!.inputs.bottom, 0)
  assert.equal(Object.values(wf).find((n) => n._meta?.title === 'KSampler')!.inputs.seed, 5)
})

let db: TestDb | null = null
let dataDir: string
let catalog: Catalog
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-reframe-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'wide.png'), wholePng(1920, 1080))
  await writeFile(join(dataDir, 'uploads', 'tall.png'), wholePng(1080, 1920))
})
after(async () => { await db?.drop() })

test('fake-comfy: размер входа читается на сервере, поля считает padFor, в ComfyUI уходит готовый граф', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await db.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")
  const comfy = await fakeComfyRun()
  try {
    const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfy.url })
    const d = { pool: db.pool, config, catalog, comfy: new ComfyClient(comfy.url, 10) }
    const pipe = catalog.items.get('reframe')!.pipeline
    await createRun(db.pool, pipe, { pipelineId: 'reframe', params: { aspect: '9:16', anchor: 'top' }, items: ['wide.png'] }, 600)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(d, lease, () => true)
    assert.equal(await finish(db.pool, lease, { status: 'succeeded' }), true)
    const g = comfy.prompts.at(-1)!.prompt
    const node = Object.values<any>(g).find((n) => n._meta?.title === 'Pad canvas')
    assert.deepEqual([node.inputs.left, node.inputs.top, node.inputs.right, node.inputs.bottom], [0, 0, 0, 2344])

    await createRun(db.pool, pipe, { pipelineId: 'reframe', params: { aspect: '16:9', anchor: 'right' }, items: ['tall.png'] }, 600)
    const lease2 = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(d, lease2, () => true)
    await finish(db.pool, lease2, { status: 'succeeded' })
    const n2 = Object.values<any>(comfy.prompts.at(-1)!.prompt).find((n) => n._meta?.title === 'Pad canvas')
    assert.deepEqual([n2.inputs.left, n2.inputs.top, n2.inputs.right, n2.inputs.bottom], [2344, 0, 0, 0])
  } finally {
    await comfy.close()
  }
})

// ops/reframe-check.py: нужны системный python3 с numpy и ffmpeg; нет их — тест пропускается, а не падает.
import { spawnSync } from 'node:child_process'
const script = new URL('../../ops/reframe-check.py', import.meta.url).pathname
const haveTools = spawnSync('python3', ['-c', 'import numpy'], { stdio: 'ignore' }).status === 0 && spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0

test('reframe-check.py: хорошее продолжение проходит; жёсткий край, сдвинутый оригинал и плоская заливка падают', (t) => {
  if (!haveTools) return t.skip('нет python3+numpy или ffmpeg')
  const r = spawnSync('python3', [script, '--selftest'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  assert.match(r.stdout, /ok\s+хорошее продолжение.*проходит/)
  assert.equal((r.stdout.match(/^ok .*падает/gm) ?? []).length, 3)
})

test('reframe-check.py: формула полей на Python совпадает с padFor на TypeScript', (t) => {
  if (!haveTools) return t.skip('нет python3+numpy или ffmpeg')
  const rows: Array<[number, number, string, string]> = []
  for (const [w, h] of [[1920, 1080], [1080, 1920], [1000, 1000], [777, 513], [3840, 2160], [641, 479]] as const) for (const a of ASPECTS) for (const c of ANCHORS) rows.push([w, h, a, c])
  const r = spawnSync('python3', [script, '--pad-grid'], { input: JSON.stringify(rows), encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const py = JSON.parse(r.stdout)
  rows.forEach((row, i) => assert.deepEqual(py[i], padFor(row[0], row[1], row[2] as never, row[3] as never), row.join(' ')))
})
