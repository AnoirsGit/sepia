import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { openFamilyStore } from '../src/families.ts'
import { buildWorkflow } from '../src/execute.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { listModels } from '../src/models.ts'
import { repoPipelines } from './helpers.ts'

const tmp = () => mkdtemp(join(tmpdir(), 'sepia-models-'))

/** Папка models/ с настоящими именами из ComfyUI владельца, но пустыми файлами. */
async function modelsRoot() {
  const root = await tmp()
  const put = async (rel: string, text = 'x') => { await mkdir(join(root, rel, '..'), { recursive: true }); await writeFile(join(root, rel), text) }
  await put('diffusion_models/krea2_turbo_int8_convrot.safetensors', 'aaaa')
  await put('diffusion_models/krea2/krea2_pn_fp8.safetensors', 'bb')
  await put('diffusion_models/WanVideo/wan.gguf')
  await put('diffusion_models/.hidden.safetensors')
  await put('diffusion_models/readme.txt')
  await put('unet/qwen-image-edit-2511-Q5_K_M.gguf', 'ccc')
  await put('unet/qwen-image-edit-2511-Q5_K_M.metadata.json')
  await put('unet/krea2_turbo_int8_convrot.safetensors', 'повтор имени — главнее diffusion_models')
  await put('text_encoders/qwen3vl_4b_fp8_scaled.safetensors')
  await put('clip/qwen_2.5_vl_7b.safetensors')
  await put('vae/qwen_image_vae.safetensors')
  return root
}

test('список: три вида, .safetensors и .gguf, unet наравне с diffusion_models, семейство — папка или неизвестно', async () => {
  const root = await modelsRoot()
  const all = listModels(root)
  assert.deepEqual(all.filter((f) => f.kind === 'diffusion').map((f) => [f.name, f.family, f.familySource, f.bytes]), [
    ['krea2_turbo_int8_convrot.safetensors', 'krea2', 'name', 4], // повтор в unet не затирает: берётся первая папка; семейство — по имени файла
    ['krea2/krea2_pn_fp8.safetensors', 'krea2', 'folder', 2],
    ['qwen-image-edit-2511-Q5_K_M.gguf', 'qwen', 'name', 3],
    ['WanVideo/wan.gguf', 'WanVideo', 'folder', 1],
  ])
  assert.deepEqual(listModels(root, 'text_encoder').map((f) => f.name), ['qwen_2.5_vl_7b.safetensors', 'qwen3vl_4b_fp8_scaled.safetensors'])
  assert.deepEqual(listModels(root, 'vae').map((f) => f.name), ['qwen_image_vae.safetensors'])
  assert.deepEqual(listModels(root, 'diffusion', undefined, 'krea2').map((f) => f.name), ['krea2_turbo_int8_convrot.safetensors', 'krea2/krea2_pn_fp8.safetensors'])
  assert.deepEqual(listModels('/нет/такой'), [])
})

test('ручное семейство модели важнее папки; ключ — вид и имя; снятие возвращает папку', async () => {
  const root = await modelsRoot()
  const fam = openFamilyStore(join(await tmp(), 'f.json'))
  fam.set('model', 'diffusion:krea2_turbo_int8_convrot.safetensors', 'flux')
  fam.set('model', 'vae:krea2/krea2_pn_fp8.safetensors', 'qwen') // другой вид с тем же именем — не наш файл
  const d = listModels(root, 'diffusion', fam)
  assert.deepEqual(d.find((f) => f.name === 'krea2_turbo_int8_convrot.safetensors'), { name: 'krea2_turbo_int8_convrot.safetensors', kind: 'diffusion', family: 'flux', familySource: 'manual', bytes: 4 })
  assert.equal(d.find((f) => f.name === 'krea2/krea2_pn_fp8.safetensors')!.familySource, 'folder')
  fam.set('model', 'diffusion:krea2_turbo_int8_convrot.safetensors', null)
  assert.equal(listModels(root, 'diffusion', fam).find((f) => f.name === 'krea2_turbo_int8_convrot.safetensors')!.familySource, 'name', 'после снятия ручного — догадка по имени')
})

async function appWith(root: string) {
  const config = loadConfig({ DATA_DIR: await tmp(), PIPELINES_DIR: repoPipelines, MODELS_ROOT: root, LORA_ROOT: await tmp(), LORA_FAMILIES_FILE: join(await tmp(), 'f.json'), COMFY_URL: 'http://127.0.0.1:9' })
  return buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
}

test('маршруты: список с фильтрами, выбор семейства (проверки как у LoRA), снятие', async () => {
  const app = await appWith(await modelsRoot())
  const get = (q: string) => app.inject({ url: `/api/models${q}` })
  assert.equal((await get('')).json().length, 7)
  assert.deepEqual((await get('?kind=vae')).json().map((f: { name: string }) => f.name), ['qwen_image_vae.safetensors'])
  assert.equal((await get('?kind=nope')).statusCode, 400)
  const post = (payload: object, prefix = '') => app.inject({ method: 'POST', url: `${prefix}/models/family`, payload })
  const name = 'krea2_turbo_int8_convrot.safetensors'
  assert.equal((await post({ kind: 'diffusion', name, family: 'flux' })).statusCode, 400)
  assert.equal((await post({ kind: 'diffusion', name: '../x.safetensors', family: 'krea2' })).statusCode, 404)
  assert.equal((await post({ kind: 'vae', name, family: 'krea2' })).statusCode, 404, 'файл другого вида')
  assert.equal((await post({ kind: 'bad', name, family: 'krea2' })).statusCode, 400)
  const ok = await post({ kind: 'diffusion', name, family: 'qwen' }, '/api')
  assert.equal(ok.statusCode, 200)
  assert.deepEqual([ok.json().family, ok.json().familySource], ['qwen', 'manual'])
  assert.equal((await get('?kind=diffusion&family=qwen')).json().length, 2, 'qwen по имени и выбранный вручную')
  assert.equal((await post({ kind: 'diffusion', name, family: null })).json().familySource, 'name')
})

test('запрос: файл должен быть на диске, семейство — подходить; без семейства (корень папки) можно; сравнение проверяет каждое значение', async () => {
  const root = await modelsRoot()
  await mkdir(join(root, 'diffusion_models/WanVideo'), { recursive: true })
  await writeFile(join(root, 'diffusion_models/WanVideo/wan.safetensors'), 'x') // .gguf в форму Krea 2 не годится по формату, этот — только по семейству
  const app = await appWith(root)
  const quote = (params: object, vary?: object, pipelineId = 'krea2-i2i') => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId, params, items: ['a.png'], ...(vary ? { vary } : {}) } })
  const msg = async (r: Awaited<ReturnType<typeof quote>>) => (r.statusCode === 200 ? 'ok' : r.json().message)
  assert.equal(await msg(await quote({ model: 'krea2/krea2_pn_fp8.safetensors' })), 'ok')
  assert.equal(await msg(await quote({ model: 'krea2_turbo_int8_convrot.safetensors' })), 'ok', 'корень папки, семейство по имени — krea2')
  assert.match(await msg(await quote({ model: 'qwen-image-edit-2511-Q5_K_M.gguf' })), /семейство «qwen», а нужно «krea2»/)
  assert.match(await msg(await quote({ model: 'нет-такого.safetensors' })), /нет среди моделей вида «diffusion»/)
  assert.match(await msg(await quote({ model: 'WanVideo/wan.safetensors' })), /семейство «WanVideo», а нужно «krea2»/)
  assert.match(await msg(await quote({ model: 'WanVideo/wan.gguf' })), /семейство «WanVideo»/)
  assert.match(await msg(await quote({ model: '../../etc/passwd' })), /нет среди моделей/)
  assert.match(await msg(await quote({ text_encoder: 'vae/qwen_image_vae.safetensors' })), /нет среди моделей вида «text_encoder»/)
  assert.equal(await msg(await quote({ vae: 'qwen_image_vae.safetensors' })), 'ok')
  const vary = (values: string[]) => ({ param: 'model', values })
  assert.equal(await msg(await quote({}, vary(['krea2/krea2_pn_fp8.safetensors', 'krea2_turbo_int8_convrot.safetensors']))), 'ok')
  assert.match(await msg(await quote({}, vary(['krea2/krea2_pn_fp8.safetensors', 'нет.safetensors']))), /нет среди моделей/)
  // style-edit: GGUF из unet
  assert.equal(await msg(await quote({ model: 'qwen-image-edit-2511-Q5_K_M.gguf' }, undefined, 'style-edit')), 'ok')
  // вручную выбранное семейство снимает запрет
  const set = await app.inject({ method: 'POST', url: '/models/family', payload: { kind: 'diffusion', name: 'WanVideo/wan.safetensors', family: 'krea2' } })
  assert.equal(set.statusCode, 200)
  assert.equal(await msg(await quote({ model: 'WanVideo/wan.safetensors' })), 'ok')
})

test('граф: значение model встаёт во вход ноды-загрузчика как есть (путь от папки вида)', async () => {
  const c = await loadPipelines(repoPipelines)
  const k = c.items.get('krea2-i2i')!
  const wf = buildWorkflow(k, { pipeline: 'krea2-i2i', params: { model: 'krea2/krea2_pn_fp8.safetensors', text_encoder: 'qwen3vl_4b_fp8_scaled.safetensors', vae: 'qwen_image_vae.safetensors' }, items: [] } as never, {}, 'p')
  const by = (t: string) => Object.values(wf).find((n) => n._meta?.title === t)!
  assert.equal(by('Model Krea 2').inputs.unet_name, 'krea2/krea2_pn_fp8.safetensors')
  assert.equal(by('Text encoder Qwen3-VL 4B').inputs.clip_name, 'qwen3vl_4b_fp8_scaled.safetensors')
  const s = c.items.get('style-edit')!
  const wf2 = buildWorkflow(s, { pipeline: 'style-edit', params: { model: 'qwen-image-edit-2511-Q5_K_M.gguf' }, items: [] } as never, {}, 'p')
  assert.equal(Object.values(wf2).find((n) => n.class_type === 'UnetLoaderGGUF')!.inputs.unet_name, 'qwen-image-edit-2511-Q5_K_M.gguf')
  assert.equal(c.problems.length, 0)
  assert.ok(await readFile(join(repoPipelines, 'krea2-i2i', 'pipeline.json'), 'utf8'))
})

test('vary по модели: во время шага значение варианта попадает в граф', async () => {
  const c = await loadPipelines(repoPipelines)
  const k = c.items.get('krea2-i2i')!
  const wf = buildWorkflow(k, { pipeline: 'krea2-i2i', params: {}, items: [], vary: { param: 'model', values: ['krea2/krea2_pn_fp8.safetensors'] } } as never, { model: 'krea2/krea2_pn_fp8.safetensors' }, 'p')
  assert.equal(Object.values(wf).find((n) => n._meta?.title === 'Model Krea 2')!.inputs.unet_name, 'krea2/krea2_pn_fp8.safetensors')
})

/** Папка models/ с апскейлерами и моделями SeedVR2 — имена с диска владельца. */
async function upscaleRoot() {
  const root = await tmp()
  const put = async (rel: string) => { await mkdir(join(root, rel, '..'), { recursive: true }); await writeFile(join(root, rel), 'xxx') }
  for (const f of ['4x-UltraSharp.pth', 'realesr-general-x4v3.pth', 'realesrganX4plus_v1.pt', 'RealESRGAN_x2plus.pth', 'new.safetensors', 'readme.txt', 'x.gguf', 'put_here']) await put(`upscale_models/${f}`)
  for (const f of ['seedvr2_ema_3b_fp8_e4m3fn.safetensors', 'seedvr2_ema_7b_sharp_fp8_e4m3fn_mixed_block35_fp16.safetensors', 'ema_vae_fp16.safetensors']) await put(`SEEDVR2/${f}`)
  return root
}

test('апскейлеры: .pth, .pt и .safetensors из upscale_models, без семейств; SeedVR2 — без VAE', async () => {
  const root = await upscaleRoot()
  assert.deepEqual(listModels(root, 'upscale').map((f) => f.name), ['4x-UltraSharp.pth', 'new.safetensors', 'realesr-general-x4v3.pth', 'RealESRGAN_x2plus.pth', 'realesrganX4plus_v1.pt'])
  assert.ok(listModels(root, 'upscale').every((f) => f.family === null && f.familySource === null && f.bytes === 3), 'имя realesr… семейством не считается')
  assert.deepEqual(listModels(root, 'seedvr2').map((f) => f.name), ['seedvr2_ema_3b_fp8_e4m3fn.safetensors', 'seedvr2_ema_7b_sharp_fp8_e4m3fn_mixed_block35_fp16.safetensors'])
  assert.deepEqual(listModels(root, 'diffusion'), [], 'апскейлеры в diffusion не попадают')
})

test('апскейлеры: маршрут /models, запрос с файлом с диска, чужой файл и выбор семейства отвергаются', async () => {
  const app = await appWith(await upscaleRoot())
  assert.equal((await app.inject({ url: '/api/models?kind=upscale' })).json().length, 5)
  const quote = (params: object, pipelineId = 'upscale', vary?: object) => app.inject({ method: 'POST', url: '/quote', payload: { pipelineId, params, items: ['a.png'], ...(vary ? { vary } : {}) } })
  assert.equal((await quote({ model: 'realesr-general-x4v3.pth' })).statusCode, 200, 'файл, которого не было в старом списке')
  assert.equal((await quote({ model: 'realesrganX4plus_v1.pt' })).statusCode, 200)
  const bad = await quote({ model: 'нет.pth' })
  assert.equal(bad.statusCode, 400)
  assert.match(bad.json().message, /нет среди моделей вида «upscale»/)
  assert.match((await quote({ model: '../x.pth' })).json().message, /нет среди моделей/)
  assert.equal((await quote({}, 'upscale', { param: 'model', values: ['4x-UltraSharp.pth', 'realesr-general-x4v3.pth'] })).statusCode, 200)
  assert.equal((await quote({}, 'upscale', { param: 'model', values: ['4x-UltraSharp.pth', 'нет.pth'] })).statusCode, 400)
  assert.equal((await quote({ model: '4x-UltraSharp.pth' }, 'upscale-video')).statusCode, 200)
  const fam = await app.inject({ method: 'POST', url: '/models/family', payload: { kind: 'upscale', name: '4x-UltraSharp.pth', family: 'qwen' } })
  assert.equal(fam.statusCode, 400, 'у апскейлеров семейств нет')
  assert.equal((await quote({ model: 'seedvr2_ema_3b_fp8_e4m3fn.safetensors' }, 'seedvr2-image')).statusCode, 200)
  assert.equal((await quote({ model: 'ema_vae_fp16.safetensors' }, 'seedvr2-image')).statusCode, 400, 'VAE не модель для SeedVR2')
})
