// Шаг 6в: каталог «задача × модель» — чистая функция из shared/, схема pipeline.json и GET /tasks.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ModelFile, Pipeline, Task } from '../../shared/types.ts'
import { buildTasks, choiceOf, planChoice, resolveChoice } from '../../shared/tasks.ts'
import { checkChoices, loadPipelines } from '../src/pipelines.ts'
import { familyFromName } from '../src/families.ts'
import { repoPipelines, testApp } from './helpers.ts'

const file = (name: string, kind: ModelFile['kind']): ModelFile => ({ name, kind, family: null, familySource: null, bytes: 1 })
const UPSCALERS = ['RealESRGAN_x2plus.pth', '4x-UltraSharp.pth', 'mystery.pth'].map((n) => file(n, 'upscale'))

async function repo(): Promise<Pipeline[]> {
  const c = await loadPipelines(repoPipelines)
  assert.deepEqual(c.problems, [])
  return [...c.items.values()].map((x) => x.pipeline)
}
const ids = (t: Task | undefined) => t?.models.map((m) => m.id)

test('каталог из пайплайнов репозитория: задачи и модели — как в рекомендации 05.12', async () => {
  const { tasks, problems } = buildTasks(await repo(), { upscale: UPSCALERS })
  assert.deepEqual(problems, [])
  assert.deepEqual(tasks.map((t) => t.id), ['upscale', 'upscale-video', 'restyle', 'faces', 'product-scene', 'banner', 'other'])
  const by = (id: string) => tasks.find((t) => t.id === id)
  // Судья (шаг 13а) — не задача формы, а проверка для агента и прогонов-эвалов: без `task`, одной строкой в «Другое».
  assert.deepEqual(by('other')!.models.map((m) => m.target.pipelineId), ['judge-image'])
  // Апскейл: файлы с диска (по умолчанию — первым) и рядом SeedVR2 3B и 7B sharp.
  assert.deepEqual(ids(by('upscale')), ['rtx-vsr', '4x-UltraSharp.pth', 'mystery.pth', 'RealESRGAN_x2plus.pth', 'seedvr2-3b', 'seedvr2-7b-sharp'])
  assert.deepEqual(ids(by('upscale-video')), ['rtx-vsr', 'RealESRGAN_x2plus.pth', '4x-UltraSharp.pth', 'mystery.pth', 'seedvr2-3b', 'seedvr2-7b-sharp'])
  // Стиль: Krea 2 · PN и Qwen Edit 2511; Turbo нет — базовой Turbo на диске нет.
  assert.deepEqual(by('restyle')?.models.map((m) => m.label), ['Krea 2 · PN', 'Qwen Edit 2511'])
  assert.deepEqual(ids(by('faces')), ['krea2-pn'])
  assert.deepEqual(by('faces')!.models[0]!.target, { pipelineId: 'krea2-face-only', params: { model: 'krea2/krea2_pn_fp8.safetensors' } })
  // У «Товара в сцене» и «Баннера» модель в графе: строка есть, параметра нет.
  assert.deepEqual(by('banner')!.models[0]!.target, { pipelineId: 'brand-banner', params: {} })
  assert.equal(by('upscale-video')!.models[0]!.media, 'video')
})

test('галочка «Доводить лица» — только у Стиля на Krea 2: krea2-i2i ↔ krea2-face', async () => {
  const { tasks } = buildTasks(await repo())
  const restyle = tasks.find((t) => t.id === 'restyle')!
  const krea = restyle.models.find((m) => m.id === 'krea2-pn')!
  assert.equal(krea.target.pipelineId, 'krea2-i2i')
  assert.deepEqual(krea.toggles.map((g) => [g.id, g.label, g.target.pipelineId]), [['faces', 'Доводить лица', 'krea2-face']])
  assert.deepEqual(restyle.models.find((m) => m.id === 'qwen-edit-2511')!.toggles, [])
  // Пайплайн-галочка своей строкой не становится.
  assert.ok(!tasks.some((t) => t.models.some((m) => m.target.pipelineId === 'krea2-face')))
  assert.deepEqual(resolveChoice(tasks, { task: 'restyle', model: 'krea2-pn', toggles: ['faces'] }), { target: { pipelineId: 'krea2-face', params: { model: 'krea2/krea2_pn_fp8.safetensors' } } })
  assert.deepEqual(resolveChoice(tasks, { task: 'restyle', model: 'krea2-pn' }), { target: { pipelineId: 'krea2-i2i', params: { model: 'krea2/krea2_pn_fp8.safetensors' } } })
  assert.match((resolveChoice(tasks, { task: 'restyle', model: 'qwen-edit-2511', toggles: ['faces'] }) as { error: string }).error, /нет галочки «faces»/)
})

test('модель чужого семейства не попадает в форму: строка ведёт в свой пайплайн, значение подходит его параметру', async () => {
  const pipelines = await repo()
  const { tasks } = buildTasks(pipelines, { upscale: UPSCALERS })
  for (const t of tasks) {
    for (const way of t.models.flatMap((m) => [m.target, ...m.toggles.map((g) => g.target)])) {
      const p = pipelines.find((x) => x.id === way.pipelineId)!
      const prm = p.params.find((x) => x.name === 'model')
      const v = way.params.model
      if (v === undefined) continue
      const fam = v.includes('/') ? v.split('/')[0] : familyFromName(v)
      assert.ok(!prm?.family || !fam || fam === prm.family, `${t.id}: «${v}» в «${p.id}» (семейство ${prm?.family})`)
    }
  }
  // Ошибка 03.12 наоборот: описание, где у Qwen строка с файлом Krea 2, не загрузится.
  const qwen = structuredClone(pipelines.find((p) => p.id === 'style-edit')!)
  qwen.choices = [{ id: 'krea2-pn', label: 'Krea 2 · PN', hint: 'x', value: 'krea2/krea2_pn_fp8.safetensors' }]
  assert.match(checkChoices(qwen).join('\n'), /семейства «krea2», а параметру «model» нужно «qwen»/)
  // И формат: .safetensors загрузчику GGUF.
  qwen.choices = [{ id: 'q', label: 'Qwen', hint: 'x', value: 'qwen-image-edit-2511.safetensors' }]
  assert.match(checkChoices(qwen).join('\n'), /не тот формат/)
})

test('модели с диска: строка на файл, описание у знакомых; список не прочитан — один файл по умолчанию', async () => {
  const pipelines = await repo()
  const up = buildTasks(pipelines, { upscale: UPSCALERS }).tasks.find((t) => t.id === 'upscale')!
  const sharp = up.models.find((m) => m.id === '4x-UltraSharp.pth')!
  assert.deepEqual([sharp.label, sharp.hint, sharp.source, sharp.target], ['4x-UltraSharp', 'резкость и детали', 'disk', { pipelineId: 'upscale', params: { model: '4x-UltraSharp.pth' } }])
  assert.equal(up.models.find((m) => m.id === 'mystery.pth')!.hint, 'файл с диска, описания нет')
  assert.equal(up.models.find((m) => m.id === 'seedvr2-3b')!.source, 'manifest')
  const blind = buildTasks(pipelines).tasks.find((t) => t.id === 'upscale')!
  assert.deepEqual(ids(blind), ['rtx-vsr', '4x-UltraSharp.pth', 'seedvr2-3b', 'seedvr2-7b-sharp'])
  // Пустая папка — апскейлеров нет, SeedVR2 остаётся.
  assert.deepEqual(ids(buildTasks(pipelines, { upscale: [] }).tasks.find((t) => t.id === 'upscale')), ['rtx-vsr', 'seedvr2-3b', 'seedvr2-7b-sharp'])
})

test('«сравнить модели»: модели одного пайплайна — одним прогоном с vary, разных — отдельными', async () => {
  const { tasks } = buildTasks(await repo(), { upscale: UPSCALERS })
  const plan = planChoice(tasks, { task: 'upscale', models: ['4x-UltraSharp.pth', 'seedvr2-3b', 'RealESRGAN_x2plus.pth'] })
  assert.deepEqual(plan, { runs: [
    { pipelineId: 'upscale', params: {}, vary: { param: 'model', values: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] }, models: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] },
    { pipelineId: 'seedvr2-image', params: { model: 'seedvr2_ema_3b_fp8_e4m3fn.safetensors' }, models: ['seedvr2-3b'] },
  ] })
  // У прогона уже своё сравнение — не сводить: по прогону на модель.
  const split = planChoice(tasks, { task: 'upscale', models: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] }, { split: true })
  assert.deepEqual('runs' in split && split.runs.map((r) => r.params.model), ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'])
  // Галочка — тем, у кого она есть: Krea 2 с лицами, Qwen без.
  const style = planChoice(tasks, { task: 'restyle', models: ['krea2-pn', 'qwen-edit-2511'], toggles: ['faces'] })
  assert.deepEqual('runs' in style && style.runs.map((r) => r.pipelineId), ['krea2-face', 'style-edit'])
  assert.match((planChoice(tasks, { task: 'upscale', models: ['нет-такой'] }) as { error: string }).error, /нет модели «нет-такой»/)
  assert.match((planChoice(tasks, { task: 'upscale', models: [] }) as { error: string }).error, /хотя бы одну/)
})

test('обратно: пайплайн и значения → строка каталога («Повторить», «Запустить с этим»)', async () => {
  const { tasks } = buildTasks(await repo(), { upscale: UPSCALERS })
  assert.deepEqual(choiceOf(tasks, 'krea2-face'), { task: 'restyle', model: 'krea2-pn', toggles: ['faces'] })
  assert.deepEqual(choiceOf(tasks, 'upscale', { model: 'RealESRGAN_x2plus.pth' }), { task: 'upscale', model: 'RealESRGAN_x2plus.pth', toggles: [] })
  assert.deepEqual(choiceOf(tasks, 'upscale', { model: 'удалён.pth' }), { task: 'upscale', model: '4x-UltraSharp.pth', toggles: [] }) // нет на диске — первая строка
  assert.deepEqual(choiceOf(tasks, 'seedvr2-video', { model: 'seedvr2_ema_7b_sharp_fp8_e4m3fn_mixed_block35_fp16.safetensors' }), { task: 'upscale-video', model: 'seedvr2-7b-sharp', toggles: [] })
  assert.equal(choiceOf(tasks, 'нет'), null)
})

test('пайплайн без задачи — строкой в «Другое»; нестыковки между пайплайнами — в problems', () => {
  const base = { description: 'Своё. Второе предложение.', kind: 'image', params: [{ name: 'image', type: 'image', label: 'x', node: 'n', input: 'i' }], output: { node: 'o', input: 'i' }, vramGb: 1, estSeconds: 1, models: [] }
  const mine = { ...base, id: 'mine', title: 'Мой граф' } as Pipeline
  const twin = { ...base, id: 'twin', title: 't', task: 'banner', choices: [{ id: 'q', label: 'Q', hint: '' }] } as Pipeline
  const twin2 = { ...twin, id: 'twin2', estSeconds: 2 } as Pipeline
  const orphan = { ...twin, id: 'orphan', task: 'faces', toggle: { id: 'x', label: 'X' } } as Pipeline
  const { tasks, problems } = buildTasks([mine, twin, twin2, orphan])
  assert.deepEqual(tasks.find((t) => t.id === 'other')!.models.map((m) => [m.id, m.label, m.hint]), [['mine', 'Мой граф', 'Своё.']])
  assert.match(problems.join('\n'), /модель «q» есть и у «twin», и у «twin2»/)
  assert.match(problems.join('\n'), /«orphan»: галочка «X» у модели «q», а пайплайна без галочки/)
})

test('схема pipeline.json: задача из списка, строгие строки «Модель», «с диска» — только без семейств', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-task-'))
  const raw = JSON.parse(await readFile(join(repoPipelines, 'upscale', 'pipeline.json'), 'utf8'))
  const put = async (name: string, change: (d: Record<string, unknown>) => void, from = 'upscale', src = raw) => {
    await cp(join(repoPipelines, from), join(dir, name), { recursive: true })
    const d = structuredClone(src)
    d.id = name
    change(d)
    await writeFile(join(dir, name, 'pipeline.json'), JSON.stringify(d))
  }
  await put('typo', (d) => { d.choices = [{ id: 'a', label: 'A', hint: '', valeu: 'x.pth' }] })
  await put('badtask', (d) => { d.task = 'draw' })
  await put('notask', (d) => { delete d.task })
  await put('nochoices', (d) => { delete d.choices })
  const qwen = JSON.parse(await readFile(join(repoPipelines, 'style-edit', 'pipeline.json'), 'utf8'))
  await put('diskdiff', (d) => { d.choices = [{ disk: true }] }, 'style-edit', qwen)
  await put('ok', () => {})
  const c = await loadPipelines(dir)
  assert.deepEqual([...c.items.keys()], ['ok'])
  const text = c.problems.join('\n')
  assert.match(text, /«typo» пропущен.*не подходит под тип Pipeline/)
  assert.match(text, /«badtask» пропущен.*task/)
  assert.match(text, /«notask» пропущен.*строки «Модель» без задачи/)
  assert.match(text, /«nochoices» пропущен.*хотя бы одна строка/)
  assert.match(text, /«diskdiff» пропущен.*только для видов без семейств/)
})

test('GET /tasks: каталог с файлами с диска сервера', async () => {
  const { app } = await testApp()
  for (const url of ['/tasks', '/api/tasks']) {
    const res = await app.inject({ url })
    assert.equal(res.statusCode, 200)
    const tasks = res.json() as Task[]
    const up = tasks.find((t) => t.id === 'upscale')!
    // testApp кладёт в models/upscale_models пять апскейлеров; SeedVR2 — строки из pipeline.json.
    assert.equal(up.models.filter((m) => m.source === 'disk').length, 5)
    assert.deepEqual(up.models.slice(-2).map((m) => m.id), ['seedvr2-3b', 'seedvr2-7b-sharp'])
    // RTX VSR — самый дешёвый пайплайн задачи (estSeconds 1), он первый; за ним файлы с диска, файл по умолчанию — первым.
    assert.deepEqual(up.models.slice(0, 2).map((m) => m.id), ['rtx-vsr', '4x-UltraSharp.pth'])
  }
})
