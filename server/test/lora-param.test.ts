// Параметр `lora` (список с диска), семейство по имени файла и проверка «загрузчик откроет этот файл».
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { familyFromName } from '../src/families.ts'
import { checkLoaderFits, listModels } from '../src/models.ts'
import { listLoras } from '../src/loras.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { validateParams } from '../src/quote.ts'
import type { ObjectInfo } from '../src/objectinfo.ts'
import { repoPipelines } from './helpers.ts'

const tmp = () => mkdtemp(join(tmpdir(), 'sepia-lp-'))
const put = async (root: string, rel: string, text = 'x') => { await mkdir(join(root, rel, '..'), { recursive: true }); await writeFile(join(root, rel), text) }

test('семейство по имени файла: qwen, krea, wan (по границе слова), flux, ltx', () => {
  const cases: Array<[string, string | null]> = [
    ['qwen-image-edit-2511-Q5_K_M.gguf', 'qwen'], ['Qwen_Image_VAE.safetensors', 'qwen'],
    ['krea2_turbo_int8_convrot.safetensors', 'krea2'], ['krea-2-pn.safetensors', 'krea2'], ['krea_dev.safetensors', 'krea2'],
    ['wan2.2_i2v.safetensors', 'wan'], ['wan22_high.gguf', 'wan'], ['my_wan.safetensors', 'wan'], ['wan_2.1_vae.safetensors', 'wan'],
    ['flux1-dev.safetensors', 'flux'], ['ltx-video.safetensors', 'ltx'],
    ['swan.safetensors', null], ['wander.safetensors', null], ['sdxl.safetensors', null],
    ['папка/qwen/x.gguf', null], // смотрим только последнюю часть пути
  ]
  for (const [name, fam] of cases) assert.equal(familyFromName(name), fam, name)
})

test('модели из корня: семейство по имени, familySource name; папка и ручной выбор главнее', async () => {
  const root = await tmp()
  for (const f of ['krea2_turbo_int8_convrot.safetensors', 'qwen-image-edit-2511-Q5_K_M.gguf', 'mystery.safetensors']) await put(root, `diffusion_models/${f}`)
  await put(root, 'diffusion_models/WanVideo/qwen-like.gguf')
  const by = new Map(listModels(root, 'diffusion').map((f) => [f.name, f]))
  assert.deepEqual([by.get('krea2_turbo_int8_convrot.safetensors')!.family, by.get('krea2_turbo_int8_convrot.safetensors')!.familySource], ['krea2', 'name'])
  assert.deepEqual([by.get('qwen-image-edit-2511-Q5_K_M.gguf')!.family, by.get('qwen-image-edit-2511-Q5_K_M.gguf')!.familySource], ['qwen', 'name'])
  assert.deepEqual([by.get('mystery.safetensors')!.family, by.get('mystery.safetensors')!.familySource], [null, null])
  assert.deepEqual([by.get('WanVideo/qwen-like.gguf')!.family, by.get('WanVideo/qwen-like.gguf')!.familySource], ['WanVideo', 'folder'])
})

test('LoRA: имя файла — последняя догадка, после заголовка и папки', async () => {
  const root = await tmp()
  await put(root, 'qwen_anime_root.safetensors') // корень, по имени
  await put(root, 'krea2/anything.safetensors') // папка
  await put(root, 'plain.safetensors') // ничего не говорит
  const l = new Map((await listLoras(root)).map((f) => [f.name, f]))
  assert.deepEqual([l.get('qwen_anime_root.safetensors')!.family, l.get('qwen_anime_root.safetensors')!.familySource], ['qwen', 'name'])
  assert.deepEqual([l.get('krea2/anything.safetensors')!.family, l.get('krea2/anything.safetensors')!.familySource], ['krea2', 'folder'])
  assert.equal(l.get('plain.safetensors')!.family, '')
})

async function appWith(models: string, loras: string, info?: ObjectInfo) {
  const config = loadConfig({ DATA_DIR: await tmp(), PIPELINES_DIR: repoPipelines, MODELS_ROOT: models, LORA_ROOT: loras, LORA_FAMILIES_FILE: join(await tmp(), 'f.json'), COMFY_URL: 'http://127.0.0.1:9' })
  return buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null, info })
}

test('параметр lora: стилевые LoRA пайплайнов — тип lora без options; список — GET /loras?family=', async () => {
  const c = await loadPipelines(repoPipelines)
  assert.deepEqual(c.problems, [])
  for (const [id, fam] of [['krea2-i2i', 'krea2'], ['krea2-face', 'krea2'], ['krea2-face-only', 'krea2'], ['style-edit', 'qwen']]) {
    const prm = c.items.get(id)!.pipeline.params.find((x) => x.name === 'style_lora')!
    assert.deepEqual([prm.type, prm.family, prm.options], ['lora', fam, undefined], id)
    assert.ok(prm.default, 'значение по умолчанию остаётся')
  }
  const loras = await tmp()
  await put(loras, 'krea2/krea2_retroanime.safetensors')
  await put(loras, 'krea2/anime-lineart.safetensors')
  await put(loras, 'qwen/a.safetensors')
  const app = await appWith(await tmp(), loras)
  const r = await app.inject({ url: '/loras?family=krea2' })
  assert.deepEqual(r.json().map((f: { name: string }) => f.name), ['krea2/anime-lineart.safetensors', 'krea2/krea2_retroanime.safetensors'])
})

test('запрос: style_lora — файл есть на диске и семейство совпало', async () => {
  const loras = await tmp()
  await put(loras, 'krea2/ok.safetensors')
  await put(loras, 'qwen/other.safetensors')
  await put(loras, 'qwen_root_anime.safetensors') // корень: qwen по имени
  const app = await appWith(await tmp(), loras)
  const quote = async (pipelineId: string, style_lora: string) => {
    const r = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId, params: { style_lora }, items: ['a.png'] } })
    return r.statusCode === 200 ? 'ok' : (r.json().message as string)
  }
  assert.equal(await quote('krea2-i2i', 'krea2/ok.safetensors'), 'ok')
  assert.equal(await quote('krea2-face', 'krea2/ok.safetensors'), 'ok')
  assert.match(await quote('krea2-i2i', 'qwen/other.safetensors'), /семейство «qwen», а нужно «krea2»/)
  assert.match(await quote('krea2-i2i', 'krea2/нет.safetensors'), /не найдена/)
  assert.match(await quote('krea2-i2i', '../x.safetensors'), /нужен путь/)
  assert.equal(await quote('style-edit', 'qwen_root_anime.safetensors'), 'ok', 'корень: семейство по имени')
  assert.match(await quote('style-edit', 'krea2/ok.safetensors'), /семейство «krea2», а нужно «qwen»/)
  // набор из пайплайна подставляет style_lora сам и этой проверке не подлежит; сравнение наборов проходит как раньше
  const preset = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'krea2-i2i', params: {}, items: ['a.png'], vary: { param: 'preset', values: ['watercolor', 'retroanime'] } } })
  assert.equal(preset.statusCode, 200)
})

test('загрузчик: список ComfyUI для входа главнее; без него — расширение (GGUF только .gguf, UNETLoader не .gguf)', () => {
  const info = (options?: string[]): ObjectInfo => ({ lookup: () => (options ? { type: 'select', options } : undefined), refresh: async () => true })
  assert.equal(checkLoaderFits(info(['a.gguf']), 'UnetLoaderGGUF', 'unet_name', 'a.gguf', 'м'), null)
  assert.match(checkLoaderFits(info(['a.gguf']), 'UnetLoaderGGUF', 'unet_name', 'b.gguf', 'м')!, /не видит файл «b.gguf»/)
  assert.match(checkLoaderFits(info(), 'UnetLoaderGGUF', 'unet_name', 'krea2_turbo.safetensors', 'м')!, /берёт только файлы \.gguf/)
  assert.equal(checkLoaderFits(info(), 'UnetLoaderGGUF', 'unet_name', 'x.GGUF', 'м'), null)
  assert.match(checkLoaderFits(info(), 'UNETLoader', 'unet_name', 'q.gguf', 'м')!, /только файлы \.safetensors, \.sft, \.pt/)
  assert.equal(checkLoaderFits(info(), 'UNETLoader', 'unet_name', 'q.sft', 'м'), null)
  assert.equal(checkLoaderFits(info(), 'VAELoader', 'vae_name', 'whatever.gguf', 'м'), null, 'правила для прочих загрузчиков нет')
  assert.equal(checkLoaderFits(info(), undefined, 'x', 'q.gguf', 'м'), null)
})

test('запрос: модель, которую загрузчик ноды не откроет, отклоняется по-русски (список ComfyUI и запасное правило)', async () => {
  const models = await tmp()
  await put(models, 'diffusion_models/krea2_turbo_int8_convrot.safetensors')
  await put(models, 'diffusion_models/qwen-image-edit-2511-Q5_K_M.gguf')
  await put(models, 'diffusion_models/qwen-edit-fake.safetensors') // семейство qwen, но GGUF-загрузчик .safetensors не откроет
  const quote = async (app: Awaited<ReturnType<typeof appWith>>, pipelineId: string, model: string) => {
    const r = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId, params: { model }, items: ['a.png'] } })
    return r.statusCode === 200 ? 'ok' : (r.json().message as string)
  }
  // запасное правило (кэша object_info нет)
  const plain = await appWith(models, await tmp())
  assert.equal(await quote(plain, 'style-edit', 'qwen-image-edit-2511-Q5_K_M.gguf'), 'ok')
  assert.match(await quote(plain, 'style-edit', 'qwen-edit-fake.safetensors'), /загрузчик «UnetLoaderGGUF» берёт только файлы \.gguf/)
  assert.match(await quote(plain, 'style-edit', 'krea2_turbo_int8_convrot.safetensors'), /семейство «krea2», а нужно «qwen»/, 'файл Krea 2 из корня больше не проходит как «не указано»')
  assert.equal(await quote(plain, 'krea2-i2i', 'krea2_turbo_int8_convrot.safetensors'), 'ok')
  // список ComfyUI: значение должно в нём быть
  const seen = new Map<string, string[]>([['UnetLoaderGGUF', ['qwen-image-edit-2511-Q5_K_M.gguf']], ['UNETLoader', ['krea2/krea2_pn_fp8.safetensors']]])
  const info: ObjectInfo = { lookup: (cls, input) => (input === 'unet_name' && seen.has(cls) ? { type: 'select', options: seen.get(cls) } : undefined), refresh: async () => true }
  const withInfo = await appWith(models, await tmp(), info)
  assert.equal(await quote(withInfo, 'style-edit', 'qwen-image-edit-2511-Q5_K_M.gguf'), 'ok')
  assert.match(await quote(withInfo, 'krea2-i2i', 'krea2_turbo_int8_convrot.safetensors'), /загрузчик «UNETLoader» не видит файл/)
})

test('набор пайплайна и validateParams без диска: тип lora не требует проверки', async () => {
  const c = await loadPipelines(repoPipelines)
  const p = c.items.get('krea2-i2i')!.pipeline
  assert.deepEqual(validateParams(p, { pipelineId: p.id, params: { style_lora: 'krea2/что-то.safetensors' }, items: ['a'] }), [])
  assert.match(validateParams(p, { pipelineId: p.id, params: { style_lora: 5 as never }, items: ['a'] }).join(), /должно быть строкой/)
})
