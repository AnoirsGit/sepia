import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { Pipeline } from '../../shared/types.ts'
import { defaultPattern, planOutputs, safeName, validateDir, validatePattern, validateSave } from '../src/naming.ts'

const pipe = (over: Partial<Pipeline> = {}): Pipeline => ({
  id: 'upscale', title: 'Апскейл', description: '', kind: 'image', params: [{ name: 'image', type: 'image', label: 'Картинки', node: 'n', input: 'i' }],
  each: { param: 'image', max: 500 }, output: { node: 'Save', input: 'filename_prefix' }, vramGb: 4, estSeconds: 8, models: [], ...over,
})
const NOW = new Date(2026, 10, 30, 14, 5)
const base = { pipeline: pipe(), originalOf: (n: string) => ({ 'u1.png': 'мой кот.png', 'u2.png': 'cat.final.jpg' } as Record<string, string>)[n], taken: () => false, now: NOW, root: '~/sepia' }

test('папка: хорошие пути, в том числе кириллица', () => {
  for (const d of [undefined, '', '  ', 'клиент', 'клиент/баннеры 2026', 'a/b/c/d/e/f', '  x/y  ']) assert.deepEqual(validateDir(d), [], String(d))
})

test('папка: обходы и мусор → русское сообщение', () => {
  const bad: Array<[string, RegExp]> = [
    ['../x', /«\.\.»/], ['a/../b', /«\.\.»/], ['/etc', /без «\/»/], ['C:/x', /без «\/»/], ['~/x', /без «\/»/], ['a\\b', /«\/», а не/],
    ['a//b', /пустая часть/], ['./a', /пустая часть/], ['a/b/c/d/e/f/g', /не больше 6/], ['a\u0007b', /управляющие/], ['a/b?', /символы/],
  ]
  for (const [d, re] of bad) {
    const e = validateDir(d)
    assert.equal(e.length, 1, d)
    assert.match(e[0]!, re)
  }
})

test('шаблон: известные подстановки годны, неизвестные и «/» — нет', () => {
  assert.deepEqual(validatePattern('{name}__{variant}-{seq}_{date}_{time}_{run}_{pipeline}'), [])
  assert.match(validatePattern('{name}__{модель}')[0]!, /неизвестная подстановка «\{модель\}»/)
  assert.match(validatePattern('a/{name}')[0]!, /«\/» в шаблоне/)
  assert.match(validatePattern('{name')[0]!, /скобки/)
  assert.match(validatePattern('  ')[0]!, /пустой/)
  assert.deepEqual(validateSave({ dir: '../x', pattern: '{zzz}' }).length, 2)
  assert.deepEqual(validateSave(undefined), [])
})

test('имя по умолчанию: с vary — {name}__{variant}, без — {name}__{pipeline}', () => {
  assert.equal(defaultPattern(true), '{name}__{variant}')
  assert.equal(defaultPattern(false), '{name}__{pipeline}')
  const withVary = planOutputs({ ...base, req: { pipelineId: 'upscale', params: {}, items: ['u1.png'], vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } } })
  assert.deepEqual(withVary.files.map((f) => f.path), ['мой кот__4x-UltraSharp.png', 'мой кот__4xLSDIR.png'])
  assert.equal(withVary.root, '~/sepia')
  const without = planOutputs({ ...base, req: { pipelineId: 'upscale', params: {}, items: ['u1.png', 'u2.png'] } })
  assert.deepEqual(without.files.map((f) => f.path), ['мой кот__upscale.png', 'cat.final__upscale.png'])
})

test('папка, шаблон, подстановки, видео даёт mp4', () => {
  const req = { pipelineId: 'upscale', params: {}, items: ['u1.png', 'u2.png'], vary: { param: 'model', values: ['a.safetensors', 'b'] }, save: { dir: ' клиент/баннеры ', pattern: '{date}_{time}_{seq}_{run}_{name}_{variant}_{pipeline}' } }
  const plan = planOutputs({ ...base, req, runId: '0123456789abcdef' })
  assert.deepEqual(plan.files.map((f) => f.path), [
    'клиент/баннеры/2026-11-30_14-05_1_01234567_мой кот_a_upscale.png',
    'клиент/баннеры/2026-11-30_14-05_2_01234567_мой кот_b_upscale.png',
    'клиент/баннеры/2026-11-30_14-05_3_01234567_cat.final_a_upscale.png',
    'клиент/баннеры/2026-11-30_14-05_4_01234567_cat.final_b_upscale.png',
  ])
  assert.equal(plan.files[1]!.variant, 'b')
  assert.match(planOutputs({ ...base, req }).files[0]!.path, /_новый_/)
  const video = planOutputs({ ...base, pipeline: pipe({ id: 'upscale-video', kind: 'video' }), req: { pipelineId: 'upscale-video', params: {}, items: ['u1.png'] } })
  assert.equal(video.files[0]!.path, 'мой кот__upscale-video.mp4')
})

test('сиды: seed-<n>, без items берётся значение из params', () => {
  const seedPipe = pipe({ id: 'product-scene', params: [{ name: 'seed', type: 'seed', label: 's', node: 'n', input: 'i', default: 42 }], each: { param: 'seed', max: 8 } })
  const a = planOutputs({ ...base, pipeline: seedPipe, req: { pipelineId: 'product-scene', params: {}, items: [1, 2] } })
  assert.deepEqual(a.files.map((f) => f.path), ['seed-1__product-scene.png', 'seed-2__product-scene.png'])
  const b = planOutputs({ ...base, pipeline: seedPipe, req: { pipelineId: 'product-scene', params: { seed: 7 } } })
  assert.equal(b.files[0]!.path, 'seed-7__product-scene.png')
  const c = planOutputs({ ...base, pipeline: seedPipe, req: { pipelineId: 'product-scene', params: {} } })
  assert.equal(c.files[0]!.path, 'seed-42__product-scene.png')
})

test('опасные символы из имени файла заменяются, длина ограничена', () => {
  assert.equal(safeName('a:b*c?'), 'a_b_c_')
  assert.equal(safeName('  ..  '), 'файл')
  assert.equal(safeName('я'.repeat(500)).length, 120)
  const plan = planOutputs({ ...base, originalOf: () => 'a<b>|c".png', req: { pipelineId: 'upscale', params: {}, items: ['x.png'] } })
  assert.equal(plan.files[0]!.path, 'a_b__c___upscale.png')
})

test('занятые имена: на диске и внутри плана получают -2, -3 и предупреждение', () => {
  const onDisk = new Set(['мой кот__upscale.png', 'мой кот__upscale-2.png'])
  const req = { pipelineId: 'upscale', params: {}, items: ['u1.png', 'u1.png'] }
  const plan = planOutputs({ ...base, taken: (p) => onDisk.has(p), req })
  assert.deepEqual(plan.files.map((f) => f.path), ['мой кот__upscale-3.png', 'мой кот__upscale-4.png'])
  assert.equal(plan.warnings.length, 2)
  assert.match(plan.warnings[0]!, /уже есть на диске.*мой кот__upscale-3\.png.*не затирается/)
  assert.equal(new Set(plan.files.map((f) => f.path)).size, 2)
  // два разных файла с одним исходным именем, на диске пусто — второй получает -2 «в этом прогоне»
  const twins = planOutputs({ ...base, originalOf: () => 'cat.png', req: { pipelineId: 'upscale', params: {}, items: ['u1.png', 'u3.png'] } })
  assert.deepEqual(twins.files.map((f) => f.path), ['cat__upscale.png', 'cat__upscale-2.png'])
  assert.match(twins.warnings[0]!, /уже есть в этом прогоне/)
})
