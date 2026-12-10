import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { buildWorkflow } from '../src/execute.ts'
import { classify } from '../src/influence.ts'
import { applyNodes, listNodeInputs, validateNodes } from '../src/nodes.ts'
import { openObjectInfo, specOf } from '../src/objectinfo.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { makeQuote } from '../src/quote.ts'
import { repoPipelines } from './helpers.ts'

const tmp = () => mkdtemp(join(tmpdir(), 'sepia-nodes-'))

/** ComfyUI из подделки: версия и описания трёх классов; `up=false` — не отвечает совсем. */
async function fakeComfy(version = '0.9.1') {
  const state = { up: true, hits: [] as string[] }
  const defs: Record<string, unknown> = {
    KSampler: { input: { required: {
      seed: ['INT', { min: 0, max: 100 }], steps: ['INT', { min: 1, max: 50 }], cfg: ['FLOAT', { min: 0, max: 20, step: 0.1 }],
      sampler_name: [['euler', 'dpmpp_2m']], scheduler: ['COMBO', { options: ['simple', 'karras'] }], denoise: ['FLOAT', { min: 0, max: 1 }],
    } } },
    CLIPTextEncode: { input: { required: { text: ['STRING', { multiline: true }], clip: ['CLIP'] } } },
    LoraLoaderModelOnly: { input: { required: { lora_name: [['qwen/a.safetensors', 'qwen/b.safetensors']], strength_model: ['FLOAT', { min: -2, max: 2 }] } } },
  }
  const server = createServer((req, res) => {
    state.hits.push(req.url ?? '')
    if (!state.up) { req.socket.destroy(); return }
    const m = /^\/object_info\/(.+)$/.exec(req.url ?? '')
    const body = req.url === '/system_stats' ? { system: { comfyui_version: version } } : m && defs[decodeURIComponent(m[1]!)] ? { [decodeURIComponent(m[1]!)]: defs[decodeURIComponent(m[1]!)] } : null
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? {}))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { url, state, close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()) }) }
}

test('влияет на результат: группы по имени входа и классу, остальное скрыто', () => {
  assert.deepEqual(classify('KSampler', 'seed'), { group: 'sampler' })
  assert.deepEqual(classify('UNETLoader', 'unet_name'), { group: 'models', kind: 'diffusion' })
  assert.deepEqual(classify('UnetLoaderGGUF', 'unet_name'), { group: 'models', kind: 'diffusion' })
  assert.deepEqual(classify('CheckpointLoaderSimple', 'ckpt_name'), { group: 'models' })
  assert.deepEqual(classify('LoraLoaderModelOnly', 'lora_name'), { group: 'lora' })
  assert.deepEqual(classify('LoraLoader', 'strength_clip'), { group: 'lora' })
  assert.deepEqual(classify('ModelSamplingAuraFlow', 'shift'), { group: 'sampler' })
  assert.deepEqual(classify('FluxGuidance', 'guidance'), { group: 'sampler' })
  assert.deepEqual(classify('CLIPTextEncode', 'text'), { group: 'prompts' })
  assert.deepEqual(classify('TextEncodeQwenImageEdit', 'prompt'), { group: 'prompts' })
  assert.deepEqual(classify('VHS_VideoCombine', 'frame_rate'), { group: 'video' })
  for (const [cls, input] of [['SaveImage', 'filename_prefix'], ['CLIPLoader', 'device'], ['ImageScaleToTotalPixels', 'upscale_method'], ['KSampler', 'tiling'], ['CLIPTextEncode', 'clip'], ['Foo', 'text']]) assert.equal(classify(cls!, input!), null, `${cls}.${input}`)
})

test('описание входа из ответа ComfyUI: числа, списки (старый и новый вид), переключатель, текст, связь', () => {
  const def = { input: { required: { a: ['INT', { min: 1, max: 9, step: 2 }], b: [['x', 'y']], c: ['COMBO', { options: ['p'] }], d: ['BOOLEAN'], e: ['STRING'], f: ['MODEL'] } } }
  assert.deepEqual(specOf(def, 'a'), { type: 'int', min: 1, max: 9, step: 2 })
  assert.deepEqual(specOf(def, 'b'), { type: 'select', options: ['x', 'y'] })
  assert.deepEqual(specOf(def, 'c'), { type: 'select', options: ['p'] })
  assert.equal(specOf(def, 'd')!.type, 'bool')
  assert.equal(specOf(def, 'e')!.type, 'text')
  assert.equal(specOf(def, 'f'), undefined)
})

test('кэш типов: по версии ComfyUI на диске; нет связи — берётся кэш; нет кэша — не угадываем лишнего', async () => {
  const c = await fakeComfy()
  const dir = join(await tmp(), 'object-info')
  const a = openObjectInfo(dir)
  assert.equal(a.lookup('KSampler', 'steps'), undefined, 'до обращения к ComfyUI ничего не известно')
  assert.equal(await a.refresh(c.url, ['KSampler', 'CLIPTextEncode', 'НетТакого']), true)
  assert.deepEqual(a.lookup('KSampler', 'steps'), { type: 'int', min: 1, max: 50, step: undefined })
  assert.deepEqual(await readdir(dir), ['0.9.1.json'])
  const before = c.state.hits.length
  await a.refresh(c.url, ['KSampler']) // уже в кэше: к классам не ходим
  assert.equal(c.state.hits.slice(before).filter((h) => h.startsWith('/object_info')).length, 0)
  c.state.up = false
  assert.equal(await a.refresh(c.url, ['KSampler']), false)
  assert.equal(openObjectInfo(dir).lookup('KSampler', 'steps')!.type, 'int', 'после перезапуска без ComfyUI кэш читается с диска')
  assert.equal(openObjectInfo(join(await tmp(), 'пусто')).lookup('KSampler', 'steps'), undefined)
  await c.close()
})

const none = { lookup: () => undefined, refresh: async () => false }

test('список входов: группы, свои входы пайплайна помечены параметром, «всё остальное» — по запросу', async () => {
  const lp = (await loadPipelines(repoPipelines)).items.get('style-edit')!
  const r = listNodeInputs(lp, none, false)
  assert.deepEqual(r.groups.map((g) => g.id), ['models', 'lora', 'sampler', 'size', 'prompts'])
  assert.equal(r.typed, false)
  const lora = r.groups.find((g) => g.id === 'lora')!.inputs
  assert.deepEqual(lora.filter((i) => i.title === 'Lightning 4 steps').map((i) => [i.input, i.value, i.curatedBy ?? null]), [['lora_name', 'qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', null], ['strength_model', 1, null]])
  assert.ok(lora.find((i) => i.title === 'Style LoRA' && i.input === 'lora_name')!.curatedBy, 'Style LoRA уже есть параметром — не показываем дважды, а связываем')
  assert.equal(r.groups.find((g) => g.id === 'models')!.inputs[0]!.kind, 'diffusion')
  assert.ok(!JSON.stringify(r).includes('filename_prefix'))
  const all = listNodeInputs(lp, none, true)
  assert.deepEqual(all.groups.at(-1)!.id, 'other')
  assert.ok(all.groups.at(-1)!.inputs.some((i) => i.input === 'device'))
  assert.ok(!all.groups.flatMap((g) => g.inputs).some((i) => i.input === 'filename_prefix'), 'префикс результата ставит sepia')
})

test('проверка правок: нет ноды/входа, связь, чужой префикс, конфликт с параметром, типы и варианты ComfyUI', async () => {
  const c = await fakeComfy()
  const info = openObjectInfo(join(await tmp(), 'oi'))
  const lp = (await loadPipelines(repoPipelines)).items.get('style-edit')!
  await info.refresh(c.url, ['KSampler', 'CLIPTextEncode', 'LoraLoaderModelOnly'])
  const errs = (nodes: unknown) => validateNodes(lp, nodes, info)
  assert.deepEqual(errs(undefined), [])
  assert.deepEqual(errs({}), [])
  assert.deepEqual(errs({ 21: { steps: 6, cfg: 1.5 } }), [])
  assert.match(errs({ 999: { steps: 1 } })[0]!, /нет ноды «999»/)
  assert.match(errs({ __proto__x: { a: 1 }, constructor: { a: 1 } }).join(), /нет ноды «constructor»/)
  assert.match(errs({ 21: { нету: 1 } })[0]!, /такого входа нет/)
  assert.match(errs({ 21: { model: 5 } })[0]!, /связь с другой нодой/)
  assert.match(errs({ 21: { steps: 99 } })[0]!, /больше 50/)
  assert.match(errs({ 21: { steps: 2.5 } })[0]!, /целое/)
  assert.match(errs({ 21: { steps: 'много' } })[0]!, /нужно число/)
  assert.match(errs({ 21: { sampler_name: 'нет' } })[0]!, /не из списка ComfyUI/)
  assert.deepEqual(errs({ 21: { sampler_name: 'euler', scheduler: 'karras' } }), [])
  assert.match(errs({ 21: { seed: 5 } })[0]!, /уже задаёт параметр «seed»/, 'вход отдан параметру — конфликт отклоняется')
  assert.match(errs({ 8: { strength_model: 1 } })[0]!, /уже задаёт параметр/)
  assert.deepEqual(errs({ 2: { strength_model: 0, lora_name: 'qwen/b.safetensors' } }), [], 'LoRA из графа: выключить силой 0 и выбрать другой файл')
  assert.match(errs({ 2: { lora_name: 'qwen/нет.safetensors' } })[0]!, /не из списка/)
  const out = lp.pipeline.output as { node: string; input: string } // у этого пайплайна выход — файл
  const outId = Object.entries(lp.workflow).find(([, n]) => n._meta?.title === out.node)![0]
  assert.match(errs({ [outId]: { [out.input]: '../../x' } })[0]!, /имя результата задаёт sepia/)
  assert.match(errs({ 21: [] })[0]!, /должен быть объектом/)
  assert.match(errs([])[0]!, /должен быть объектом/)
  assert.match(errs({ 21: { steps: { a: 1 } } })[0]!, /число, текст или да\/нет/)
  await c.close()
})

test('без ответов ComfyUI: числа проверяются по типу значения в графе, имена файлов и чужой текст — нет', async () => {
  const lp = (await loadPipelines(repoPipelines)).items.get('style-edit')!
  const errs = (nodes: unknown) => validateNodes(lp, nodes, none)
  assert.deepEqual(errs({ 2: { strength_model: 0.5 } }), [])
  assert.match(errs({ 2: { strength_model: 'x' } })[0]!, /нужно число/)
  assert.match(errs({ 2: { lora_name: '../../etc/passwd' } })[0]!, /без списка вариантов от ComfyUI|только в промптах/)
  assert.match(errs({ 5: { device: 'cpu' } })[0]!, /без списка вариантов|только в промптах/)
  assert.match(errs({ 31: { image: '../../../etc/passwd' } })[0]!, /уже задаёт параметр|без списка/)
})

test('применение: последним, поверх параметров; число-строка становится числом; граф пайплайна цел', async () => {
  const c = await loadPipelines(repoPipelines)
  const lp = c.items.get('style-edit')!
  const wf = buildWorkflow(lp, { pipeline: 'style-edit', params: { seed: 7 }, items: [], vary: null, save: null, loras: [{ name: 'qwen/a.safetensors', strength: 1 }], nodes: { 21: { steps: '8', cfg: 2 }, 2: { strength_model: 0 } } } as never, { seed: 7 }, 'p')
  assert.equal(wf['21']!.inputs.steps, 8)
  assert.equal(wf['21']!.inputs.cfg, 2)
  assert.equal(wf['21']!.inputs.seed, 7, 'параметр остался')
  assert.equal(wf['2']!.inputs.strength_model, 0)
  assert.equal(wf.sepia_lora_1!.inputs.lora_name, 'qwen/a.safetensors', 'свои LoRA встали как раньше')
  assert.notEqual(lp.workflow['2']!.inputs.strength_model, 0, 'исходный граф не тронут')
  const copy = structuredClone(lp.workflow)
  applyNodes(copy, { 999: { x: 1 }, 21: { нету: 1 } }) // чего нет — не создаётся
  assert.deepEqual(copy, lp.workflow)
})

test('хэш: правки нод меняют его, пустые — нет', async () => {
  const p = (await loadPipelines(repoPipelines)).items.get('style-edit')!.pipeline
  const base = { pipelineId: 'style-edit', params: {}, items: ['a.png'] }
  assert.equal(makeQuote(p, base).paramsHash, makeQuote(p, { ...base, nodes: {} }).paramsHash)
  assert.notEqual(makeQuote(p, base).paramsHash, makeQuote(p, { ...base, nodes: { 21: { steps: 6 } } }).paramsHash)
  assert.notEqual(makeQuote(p, { ...base, nodes: { 21: { steps: 6 } } }).paramsHash, makeQuote(p, { ...base, nodes: { 21: { steps: 7 } } }).paramsHash)
})

test('маршруты: GET /pipelines/:id/nodes и запрос с nodes', async () => {
  const c = await fakeComfy()
  const config = loadConfig({ DATA_DIR: await tmp(), PIPELINES_DIR: repoPipelines, COMFY_URL: c.url, LORA_ROOT: await tmp(), MODELS_ROOT: await tmp(), LORA_FAMILIES_FILE: join(await tmp(), 'f.json') })
  const app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
  assert.equal((await app.inject({ url: '/api/pipelines/нет/nodes' })).statusCode, 404)
  const quote = (nodes: unknown) => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'style-edit', params: {}, items: ['a.png'], nodes } })
  assert.equal((await quote({ 21: { steps: 99 } })).statusCode, 200, 'до первого обращения к нодам типов ещё нет: число проверяется только как число')
  assert.match((await quote({ 21: { steps: 'x' } })).json().message, /нужно число/)
  const r = (await app.inject({ url: '/api/pipelines/style-edit/nodes' })).json()
  assert.equal(r.groups.find((g: { id: string }) => g.id === 'sampler').inputs.find((i: { input: string }) => i.input === 'steps').typed, true)
  assert.equal(r.typed, false, 'часть классов ComfyUI не описал')
  assert.equal((await quote({ 21: { steps: 6 } })).statusCode, 200)
  assert.match((await quote({ 21: { steps: 99 } })).json().message, /больше 50/)
  assert.match((await quote({ 21: { seed: 1 } })).json().message, /уже задаёт параметр/)
  assert.ok(JSON.parse(await readFile(join(config.dataDir, 'object-info', '0.9.1.json'), 'utf8')).KSampler)
  const all = (await app.inject({ url: '/pipelines/style-edit/nodes?all=1' })).json()
  assert.equal(all.groups.at(-1).id, 'other')
  c.state.up = false
  assert.equal((await app.inject({ url: '/api/pipelines/style-edit/nodes' })).statusCode, 200, 'ComfyUI выключен — отвечаем по кэшу')
  await c.close()
})

test('правки: чужой префикс, пути и код отклоняются на любой ноде, свободный текст — только в промптах и не длиннее 10 000', async () => {
  const lp = structuredClone((await loadPipelines(repoPipelines)).items.get('style-edit')!)
  // Вторая нода сохранения и «опасные» входы у импортированных нод.
  lp.workflow['900'] = { class_type: 'SaveImage', inputs: { filename_prefix: 'x', images: ['1', 0] }, _meta: { title: 'Второй Save' } } as never
  lp.workflow['901'] = { class_type: 'VHS_LoadVideoPath', inputs: { video: 'a.mp4' } } as never
  lp.workflow['902'] = { class_type: 'SomeEval', inputs: { expression: 'a+b', note: 'ok' } } as never
  const typed = { lookup: (cls: string, input: string) => (cls === 'CLIPTextEncode' || cls === 'SaveImage' || cls === 'VHS_LoadVideoPath' || cls === 'SomeEval' ? { type: 'text' as const } : undefined), refresh: async () => true }
  for (const info of [typed, none]) {
    const errs = (nodes: unknown) => validateNodes(lp, nodes, info)
    assert.match(errs({ 900: { filename_prefix: 'sepia/другой-прогон/1' } })[0]!, /не принимаются/)
    assert.match(errs({ 901: { video: '/etc/passwd' } })[0]!, /не принимаются|только в промптах|без списка/)
    assert.match(errs({ 902: { expression: '__import__("os")' } })[0]!, /не принимаются/)
    assert.match(errs({ 902: { note: 'любой текст' } })[0]!, /только в промптах|без списка/)
  }
  lp.workflow['903'] = { class_type: 'CLIPTextEncode', inputs: { text: 'x' }, _meta: { title: 'Мой промпт' } } as never
  const prompt = '903'
  const ok = (info: typeof none, v: string) => validateNodes(lp, { [prompt]: { text: v } }, info)
  assert.deepEqual(ok(typed as never, 'новый промпт'), [])
  assert.match(ok(typed as never, 'я'.repeat(10_001))[0]!, /длиннее 10000/)
  assert.match(ok(none, 'я'.repeat(900_000))[0]!, /длиннее 10000|без списка/)
})
