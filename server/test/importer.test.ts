import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { mkdtemp, mkdir, writeFile, cp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { assignTitles, buildPipeline, cleanGraph, familyOf, ImportError, sanitizeGraph } from '../src/importer.ts'
import { checkAgainstWorkflow, loadPipelines, pipelineSchema, type Workflow } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'

const fixture = (): Workflow => JSON.parse(readFileSync(new URL('./fixtures/owner-facedetailer.api.json', import.meta.url), 'utf8'))
const LORA = 'krea2/some_lora.safetensors'
const classes = (g: Workflow) => Object.values(g).map((n) => n.class_type)

test('очистка: превью, сравнение, звук и проходная нода уходят; главное сохранение — то, что дальше по цепочке', () => {
  const { graph, report } = cleanGraph(fixture(), { loraName: LORA })
  assert.equal(report.output, '174')
  for (const gone of ['PreviewImage', 'Image Comparer (rgthree)', 'PlaySound|pysssss', 'easy cleanGpuUsed']) assert.ok(!classes(graph).includes(gone), gone)
  assert.equal(classes(graph).filter((c) => c === 'SaveImage').length, 1)
  assert.ok(report.dropped.some((d) => d.includes('106 SaveImage')))
  assert.deepEqual(graph['174']!.inputs.images, ['175', 0]) // проходная нода обойдена
})

test('очистка: LoRA Manager → LoraLoader с силой 0, а повторный такой же схлопывается', () => {
  const { graph, report } = cleanGraph(fixture(), { loraName: LORA })
  assert.ok(!classes(graph).some((c) => /manager/i.test(c)))
  const loras = Object.entries(graph).filter(([, n]) => n.class_type === 'LoraLoader')
  assert.equal(loras.length, 1)
  assert.equal(loras[0]![1].inputs.strength_model, 0)
  assert.equal(loras[0]![1].inputs.strength_clip, 0)
  assert.equal(loras[0]![1].inputs.lora_name, LORA)
  assert.ok(report.loraManager.some((l) => l.includes('были LoRA: 1')))
  // детайлер теперь берёт модель из той же LoRA, что и главный сэмплер
  assert.deepEqual(graph['175']!.inputs.model, [loras[0]![0], 0])
})

test('очистка: одинаковые загрузчики сливаются в один, ссылки переписаны', () => {
  const { graph, report } = cleanGraph(fixture(), { loraName: LORA })
  assert.equal(classes(graph).filter((c) => c === 'UNETLoader').length, 1)
  assert.equal(classes(graph).filter((c) => c === 'CLIPLoader').length, 1)
  assert.equal(classes(graph).filter((c) => c === 'VAELoader').length, 1)
  assert.ok(report.merged.length >= 3)
  assert.deepEqual(graph['175']!.inputs.vae, ['100', 0])
  assert.deepEqual(graph['175']!.inputs.clip, ['99', 0])
})

test('очистка: несколько сохранений без главного — просьба указать --output; указанный берётся', () => {
  const g = fixture()
  // два независимых сохранения
  g['300'] = { class_type: 'LoadImage', inputs: { image: 'x.png' }, _meta: { title: 'Other' } }
  g['301'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['300', 0] }, _meta: { title: 'Other save' } }
  assert.throws(() => cleanGraph(g, { loraName: LORA }), (e: unknown) => e instanceof ImportError && e.code === 'MANY_OUTPUTS' && e.extra.includes('301'))
  const { report } = cleanGraph(g, { loraName: LORA, output: '301' })
  assert.equal(report.output, '301')
  assert.throws(() => cleanGraph(g, { output: '30' }), (e: unknown) => e instanceof ImportError && e.code === 'BAD_OUTPUT')
})

test('очистка: без файла для заглушки LoRA Manager не заменяется молча', () => {
  assert.throws(() => cleanGraph(fixture()), (e: unknown) => e instanceof ImportError && e.code === 'NO_LORA_NAME')
})

test('заголовки: роли по классу и подключению', () => {
  const { graph } = assignTitles(cleanGraph(fixture(), { loraName: LORA }).graph)
  const title = (id: string) => graph[id]!._meta!.title
  assert.equal(title('150'), 'KSampler')
  assert.equal(title('90'), 'Positive')
  assert.equal(title('205'), 'Negative')
  assert.equal(title('181'), 'Face prompt')
  assert.equal(title('206'), 'Face negative')
  assert.equal(title('147'), 'Input image')
  assert.equal(title('174'), 'Save')
  assert.equal(title('98'), 'Model')
  assert.equal(title('99'), 'Text encoder')
  assert.equal(title('100'), 'VAE')
  assert.equal(title('84'), 'Style LoRA')
  assert.equal(title('204'), 'Work size')
  assert.equal(title('170'), 'Face detector')
  assert.equal(title('175'), 'FaceDetailer')
  const all = Object.values(graph).map((n) => n._meta!.title)
  assert.equal(new Set(all).size, all.length, 'заголовки не повторяются')
  assert.ok(all.every((t) => /^[\x20-\x7e]+$/.test(t!)), 'нет нелатинских заголовков')
})

test('заголовки: повторы получают номера', () => {
  const g: Workflow = {
    '1': { class_type: 'VAELoader', inputs: { vae_name: 'a.safetensors' }, _meta: { title: 'x' } },
    '2': { class_type: 'VAELoader', inputs: { vae_name: 'b.safetensors' }, _meta: { title: 'y' } },
  }
  const { graph } = assignTitles(g)
  assert.deepEqual([graph['1']!._meta!.title, graph['2']!._meta!.title], ['VAE', 'VAE 2'])
})

test('очистка текстов: промпты, имена файлов, сиды и префикс результата', () => {
  const titled = assignTitles(cleanGraph(fixture(), { loraName: LORA }).graph).graph
  const { graph, report } = sanitizeGraph(titled, 'my-flow')
  const dump = JSON.stringify(graph)
  assert.ok(!dump.includes('SECRET'), 'личных текстов не осталось')
  assert.ok(!dump.includes('private name'))
  assert.equal(graph['147']!.inputs.image, 'input.png')
  assert.equal(graph['174']!.inputs.filename_prefix, 'sepia/my-flow')
  assert.equal(graph['150']!.inputs.seed, 42)
  assert.equal(graph['175']!.inputs.wildcard, '')
  assert.match(String(graph['90']!.inputs.text), /photograph/i)
  assert.match(String(graph['205']!.inputs.text), /blurry/)
  assert.ok(report.prompts.length >= 4)
  assert.ok(report.files.length >= 1)
})

test('параметры: из графа получаются прежние имена, модели и LoRA', () => {
  const clean = assignTitles(cleanGraph(fixture(), { loraName: LORA }).graph).graph
  const g = sanitizeGraph(clean, 'my-flow').graph
  const { pipeline: p, notes } = buildPipeline(g, { id: 'my-flow', title: 'Мой', group: { id: 'krea2' }, variant: 'с лицами' })
  const names = p.params.map((x) => x.name)
  assert.deepEqual(names.slice(0, 4), ['image', 'prompt', 'model', 'negative'])
  for (const n of ['denoise', 'steps', 'cfg', 'megapixels', 'seed', 'face_prompt', 'face_denoise', 'face_min', 'text_encoder', 'vae']) assert.ok(names.includes(n), n)
  const model = p.params.find((x) => x.name === 'model')!
  assert.equal(model.type, 'model')
  assert.equal(model.kind, 'diffusion')
  assert.equal(model.family, 'krea2')
  assert.equal(model.default, 'krea2/krea2_pn_fp8.safetensors')
  assert.equal(p.params.find((x) => x.name === 'text_encoder')!.kind, 'text_encoder')
  assert.deepEqual(p.lora, { family: 'krea2', after: 'Style LoRA' })
  assert.equal(p.kind, 'image')
  assert.deepEqual(p.each, { param: 'image', max: 200 })
  assert.deepEqual(p.output, { node: 'Save', input: 'filename_prefix' })
  assert.deepEqual(p.group, { id: 'krea2' })
  assert.ok(p.models.includes('diffusion_models/krea2/krea2_pn_fp8.safetensors'))
  assert.ok(p.models.includes('ultralytics/bbox/face_yolov9c.pt'))
  assert.ok(notes.some((n) => n.includes('vramGb')))
  // select: значение по умолчанию всегда в списке
  for (const x of p.params) if (x.type === 'select') assert.ok(x.options!.includes(String(x.default)), x.name)
  // настоящая схема и сверка с графом
  const parsed = pipelineSchema.parse(p)
  assert.deepEqual(checkAgainstWorkflow(parsed, g), [])
})

test('параметры: граф без папки у модели — без блока lora, с пояснением', () => {
  const g = sanitizeGraph(assignTitles(cleanGraph(fixture(), { loraName: LORA }).graph).graph, 'x').graph
  g['98']!.inputs.unet_name = 'flat.safetensors'
  const r = buildPipeline(g, { id: 'x', title: 'X' })
  assert.equal(r.pipeline.lora, undefined)
  assert.ok(r.notes.some((n) => n.includes('lora')))
  assert.equal(familyOf('Krea 2/f.safetensors'), 'krea-2')
  assert.equal(familyOf('f.safetensors'), undefined)
})

test('каталог: свои пайплайны читаются вторым источником и побеждают встроенный с тем же id', async () => {
  const mine = await mkdtemp(join(tmpdir(), 'sepia-mine-'))
  await cp(join(repoPipelines, 'upscale'), join(mine, 'upscale'), { recursive: true })
  const p = JSON.parse(readFileSync(join(mine, 'upscale', 'pipeline.json'), 'utf8'))
  p.title = 'Мой апскейл'
  await writeFile(join(mine, 'upscale', 'pipeline.json'), JSON.stringify(p))
  await cp(join(repoPipelines, 'upscale'), join(mine, 'only-mine'), { recursive: true })
  await writeFile(join(mine, 'only-mine', 'pipeline.json'), JSON.stringify({ ...p, id: 'only-mine' }))
  const c = await loadPipelines(repoPipelines, mine)
  assert.deepEqual(c.problems, [])
  assert.equal(c.items.get('upscale')!.pipeline.title, 'Мой апскейл')
  assert.ok(c.items.has('only-mine'))
  assert.ok(c.items.has('krea2-face'))
  // нет папки своих — не ошибка
  assert.deepEqual((await loadPipelines(repoPipelines, join(mine, 'нет'))).problems, [])
  // сломанный свой не прячет встроенный
  await mkdir(join(mine, 'krea2-i2i'))
  await writeFile(join(mine, 'krea2-i2i', 'pipeline.json'), '{"id":"krea2-i2i"}')
  await writeFile(join(mine, 'krea2-i2i', 'workflow.api.json'), '{}')
  const d = await loadPipelines(repoPipelines, mine)
  assert.ok(d.items.has('krea2-i2i'))
  assert.equal(d.problems.length, 1)
})
