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
  // Импортированный граф задачи не знает (её не пишет importer) — он попадёт в «Другое» и ни с кем не спорит.
  await writeFile(join(mine, 'only-mine', 'pipeline.json'), JSON.stringify({ ...p, id: 'only-mine', task: undefined, choices: undefined }))
  const c = await loadPipelines(repoPipelines, mine)
  assert.deepEqual(c.problems, [])
  assert.equal(c.items.get('upscale')!.pipeline.title, 'Мой апскейл')
  assert.ok(c.items.has('only-mine'))
  assert.ok(c.items.has('krea2-face'))
  // Копия с той же задачей и теми же строками «Модель» работает, но каталог задач называет нестыковку (шаг 6в).
  await writeFile(join(mine, 'only-mine', 'pipeline.json'), JSON.stringify({ ...p, id: 'only-mine' }))
  const twin = await loadPipelines(repoPipelines, mine)
  assert.ok(twin.items.has('only-mine'))
  assert.match(twin.problems.join('\n'), /каталог задач: .*модель «4x-UltraSharp\.pth» есть и у/)
  await writeFile(join(mine, 'only-mine', 'pipeline.json'), JSON.stringify({ ...p, id: 'only-mine', task: undefined, choices: undefined }))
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

// ——— правки после ревью: чистка всех строк ———

import { isSettingsWrite } from '../src/importer.ts'

const secretGraph = (): Workflow => ({
  '1': { class_type: 'CLIPLoader', inputs: { clip_name: 'krea2/te.safetensors', type: 'qwen' }, _meta: { title: 'SECRET title' } },
  '2': { class_type: 'CLIPTextEncodeFlux', inputs: { clip: ['1', 0], clip_l: 'SECRET clip_l', t5xxl: 'SECRET t5', guidance: 3.5 }, _meta: { title: 'Positive' } },
  '3': { class_type: 'CLIPTextEncodeSDXL', inputs: { clip: ['1', 0], text_g: 'SECRET g', text_l: 'SECRET l' }, _meta: { title: 'Negative' } },
  '4': { class_type: 'ImpactWildcardEncode', inputs: { clip: ['1', 0], wildcard_text: 'SECRET wild', populated_text: 'SECRET pop' }, _meta: { title: 'Face prompt' } },
  '5': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'SECRET linked' }, _meta: { title: 'str' } },
  '6': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 0], text: ['5', 0] }, _meta: { title: 'Positive 2' } },
  '7': { class_type: 'LoraLoaderModelOnly', inputs: { model: ['9', 0], lora_name: 'SECRET_lora.safetensors', strength_model: 1 }, _meta: { title: 'Style LoRA' } },
  '8': { class_type: 'KSampler', inputs: { sampler_name: 'euler', scheduler: 'simple', seed: 7, note: 'SECRET note' }, _meta: { title: 'KSampler' } },
  '9': { class_type: 'UNETLoader', inputs: { unet_name: 'krea2/m.safetensors', weight_dtype: 'default' }, _meta: { title: 'Model' } },
})

test('чистка: ни одна строка, кроме перечислений, не остаётся; отчёт без значений', () => {
  for (const objectInfo of [null, undefined]) {
    const { graph, report } = sanitizeGraph(assignTitles(secretGraph()).graph, 'x', { objectInfo, loraName: 'krea2/stub.safetensors' })
    assert.ok(!JSON.stringify(graph).includes('SECRET'), 'нашли личное: ' + JSON.stringify(graph).match(/SECRET[^"]*/g))
    assert.equal(graph['7']!.inputs.lora_name, 'krea2/stub.safetensors')
    assert.equal(graph['9']!.inputs.unet_name, 'krea2/m.safetensors')
    assert.equal(graph['8']!.inputs.sampler_name, 'euler')
    assert.ok(report.untouched.some((u) => u.endsWith('.unet_name')))
    assert.ok(!JSON.stringify(report).includes('SECRET'), 'в отчёте значений нет')
  }
})

test('чистка: с object_info свободный STRING стирается, список вариантов остаётся (структурное правило)', () => {
  const objectInfo = { MyNode: { input: { required: { mood: [['a', 'b']], memo: ['STRING', {}], kind: ['COMBO', { options: ['x'] }] } } } }
  const g: Workflow = { '1': { class_type: 'MyNode', inputs: { mood: 'a', memo: 'SECRET', kind: 'x' }, _meta: { title: 'MyNode' } } }
  const { graph, report } = sanitizeGraph(g, 'x', { objectInfo })
  assert.deepEqual(graph['1']!.inputs, { mood: 'a', memo: '', kind: 'x' })
  assert.deepEqual(report.untouched.sort(), ['1 «MyNode».kind', '1 «MyNode».mood'])
})

test('заголовки: чужой заголовок латиницей не сохраняется', () => {
  const { graph } = assignTitles({ '1': { class_type: 'ShowText', inputs: {}, _meta: { title: 'my secret prompt about X' } } })
  assert.equal(graph['1']!._meta!.title, 'ShowText')
})

test('параметры: текст кодировщика по связи — литерал источника или нейтральная фраза, не «12,0»', () => {
  const g: Workflow = {
    '1': { class_type: 'PrimitiveStringMultiline', inputs: { value: 'literal from node' }, _meta: { title: 'a' } },
    '2': { class_type: 'CLIPTextEncode', inputs: { text: ['1', 0] }, _meta: { title: 'Positive' } },
    '3': { class_type: 'StringConcatenate', inputs: { string_a: ['1', 0], string_b: 'x' }, _meta: { title: 'c' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { text: ['3', 0] }, _meta: { title: 'Negative' } },
    '5': { class_type: 'KSampler', inputs: { positive: ['2', 0], negative: ['4', 0], steps: 20 }, _meta: { title: 'KSampler' } },
    '6': { class_type: 'SaveImage', inputs: { images: ['5', 0], filename_prefix: 'x' }, _meta: { title: 'Save' } },
  }
  const { pipeline } = buildPipeline(g, { id: 'x', title: 'X' })
  const d = (n: string) => String(pipeline.params.find((p) => p.name === n)!.default)
  assert.equal(d('prompt'), 'literal from node')
  assert.ok(!/12,0|,/.test(d('negative').slice(0, 5)) && d('negative') !== '3,0')
})

test('перехват настроек: запись в /api/settings, /api/userdata и /settings обрывается, чтение — нет', () => {
  assert.equal(isSettingsWrite('POST', 'http://127.0.0.1:8188/api/settings/Comfy.X'), true)
  assert.equal(isSettingsWrite('PUT', 'http://127.0.0.1:8188/api/userdata/workflows%2Fa.json'), true)
  assert.equal(isSettingsWrite('POST', 'http://127.0.0.1:8188/settings'), true)
  assert.equal(isSettingsWrite('GET', 'http://127.0.0.1:8188/api/settings'), false)
  assert.equal(isSettingsWrite('POST', 'http://127.0.0.1:8188/api/prompt'), false)
})
