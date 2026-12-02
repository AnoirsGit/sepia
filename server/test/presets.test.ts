import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, writeFile, cp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mergeValues } from '../src/effective.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { planOutputs } from '../src/naming.ts'
import { buildWorkflow } from '../src/execute.ts'
import { repoPipelines, testApp } from './helpers.ts'

const catalog = await loadPipelines(repoPipelines)
const style = catalog.items.get('style-edit')!
const pipe = style.pipeline
const quote = (app: Awaited<ReturnType<typeof testApp>>['app'], body: object, url = '/quote') => app.inject({ method: 'POST', url, payload: body })

test('style-edit загружается: восемь наборов', () => {
  assert.deepEqual(catalog.problems, [])
  assert.equal(pipe.presets!.length, 8)
})

test('слои значений: умолчание ← params ← набор из params ← набор шага ← значения шага', () => {
  const photo = pipe.presets!.find((x) => x.id === 'photo')!.values
  const anime = pipe.presets!.find((x) => x.id === 'anime')!.values
  // только умолчания
  assert.equal(mergeValues(pipe, {}, {}).style_lora_strength, '0')
  // params перекрывает умолчание
  assert.equal(mergeValues(pipe, { skin: '0.4' }, {}).skin, '0.4')
  // набор из params перекрывает params
  const a = mergeValues(pipe, { skin: '0.4', preset: 'photo' }, {})
  assert.equal(a.skin, photo.skin)
  assert.equal(a.prompt, photo.prompt)
  assert.equal('preset' in a, false, 'служебный ключ в значения не попадает')
  // набор шага перекрывает набор из params
  const b = mergeValues(pipe, { preset: 'photo' }, { preset: 'anime' })
  assert.equal(b.prompt, anime.prompt)
  assert.equal(b.style_lora, anime.style_lora)
  // значения шага (файл, сид, вариант другого параметра) сильнее всех
  const c = mergeValues(pipe, { preset: 'photo' }, { preset: 'anime', image: 'sepia/x.png', seed: 7, skin: '1' })
  assert.deepEqual([c.image, c.seed, c.skin], ['sepia/x.png', 7, '1'])
  // неизвестный набор ничего не добавляет
  assert.equal(mergeValues(pipe, { preset: 'нет' }, {}).prompt, pipe.params.find((x) => x.name === 'prompt')!.default)
})

test('buildWorkflow: набор попадает в граф, строка силы LoRA — числом', () => {
  const wf = buildWorkflow(style, { pipeline: 'style-edit', params: {}, items: ['a.png'], vary: { param: 'preset', values: ['photo', 'anime'] }, save: null }, { preset: 'anime', image: 'sepia/a.png' }, 'sepia/r/1')
  assert.equal(wf['8']!.inputs.strength_model, 0.9)
  assert.match(String(wf['10']!.inputs.prompt), /anime/i)
  assert.equal(wf['31']!.inputs.image, 'sepia/a.png')
  assert.equal(style.workflow['8']!.inputs.strength_model, 0, 'граф пайплайна не испорчен')
})

test('сломанный набор делает пайплайн проблемой, остальные живут', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-pre-'))
  const src = JSON.parse(await readFile(join(repoPipelines, 'style-edit', 'pipeline.json'), 'utf8'))
  const cases: Array<[string, (p: any) => void, RegExp]> = [
    ['dup', (p) => p.presets.push({ ...p.presets[0] }), /объявлен дважды/],
    ['nokey', (p) => (p.presets[0].values.нет_такого = 1), /параметра «нет_такого» нет/],
    ['badsel', (p) => (p.presets[0].values.skin = '9'), /не из списка/],
    ['file', (p) => (p.presets[0].values.image = 'x.png'), /файловый параметр/],
  ]
  for (const [name, mutate, re] of cases) {
    const p = structuredClone(src)
    p.id = name
    mutate(p)
    await mkdir(join(dir, name))
    await writeFile(join(dir, name, 'pipeline.json'), JSON.stringify(p))
    await cp(join(repoPipelines, 'style-edit', 'workflow.api.json'), join(dir, name, 'workflow.api.json'))
  }
  const c = await loadPipelines(dir)
  assert.equal(c.items.size, 0)
  assert.equal(c.problems.length, 4)
  for (const [name, , re] of cases) assert.match(c.problems.find((x) => x.includes(`«${name}»`))!, re)
})

test('/quote: params.preset и vary по preset — проверки', async () => {
  const { app } = await testApp()
  const base = { pipelineId: 'style-edit', params: {}, items: ['a.png', 'b.png'] }
  const ok = await quote(app, { ...base, params: { preset: 'photo' } })
  assert.equal(ok.statusCode, 200)
  const bad = await quote(app, { ...base, params: { preset: 'нет' } })
  assert.equal(bad.statusCode, 400)
  assert.match(bad.json().message, /набор «нет» не найден/)
  // preset у пайплайна без наборов — лишний параметр
  assert.match((await quote(app, { pipelineId: 'upscale', params: { image: 'a.png', preset: 'x' } })).json().message, /лишний параметр «preset»/)
  // сравнение наборов
  const q = (await quote(app, { ...base, vary: { param: 'preset', values: ['photo', 'anime', '3d'] } })).json()
  assert.equal(q.steps, 6)
  assert.equal(q.seconds, pipe.estSeconds * 6)
  assert.notEqual(q.paramsHash, (await quote(app, base)).json().paramsHash)
  const cases: Array<[object, RegExp]> = [
    [{ values: ['photo'] }, /от 2 до 12/],
    [{ values: ['photo', 'photo'] }, /повторяются/],
    [{ values: ['photo', 'нет'] }, /нет набора «нет»/],
    [{ values: Array.from({ length: 13 }, (_, i) => `p${i}`) }, /от 2 до 12/],
  ]
  for (const [vary, re] of cases) {
    const r = await quote(app, { ...base, vary: { param: 'preset', ...vary } })
    assert.equal(r.statusCode, 400)
    assert.match(r.json().message, re)
  }
  const noPresets = await quote(app, { pipelineId: 'upscale', params: { image: 'a.png' }, vary: { param: 'preset', values: ['a', 'b'] } })
  assert.match(noPresets.json().message, /нет наборов/)
})

test('/outputs/plan с vary по preset: {variant} — id набора; /api тоже', async () => {
  const { app } = await testApp()
  const body = { pipelineId: 'style-edit', params: {}, items: ['a.png'], vary: { param: 'preset', values: ['photo', 'watercolor'] } }
  for (const url of ['/outputs/plan', '/api/outputs/plan']) {
    const plan = (await quote(app, body, url)).json()
    assert.deepEqual(plan.files.map((f: { path: string }) => f.path), ['a__photo.png', 'a__watercolor.png'])
  }
})

test('naming: id набора идёт в {variant} как есть', () => {
  const plan = planOutputs({ pipeline: pipe, req: { pipelineId: 'style-edit', params: {}, items: ['u.png'], vary: { param: 'preset', values: ['3d', 'oil'] } }, originalOf: () => 'кот.png', taken: () => false, now: new Date(2026, 11, 2), root: '' })
  assert.deepEqual(plan.files.map((f) => f.path), ['кот__3d.png', 'кот__oil.png'])
})
