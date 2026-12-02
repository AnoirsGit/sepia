import assert from 'node:assert/strict'
import { test } from 'node:test'
import { checkPipeline, gpuStatus } from '../src/comfy.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { run } from '../src/cli/check-pipelines.ts'
import { fakeComfy, repoPipelineCount, repoPipelines, testApp } from './helpers.ts'

// Каталог нод так, как его отдаёт ComfyUI: вход → [список вариантов].
const loader = (input: string, options: string[]) => ({ input: { required: { [input]: [options] } } })
const upscaleInfo = {
  LoadImage: { input: { required: { image: [['x.png']] } } },
  UpscaleModelLoader: loader('model_name', ['4x-UltraSharp.pth']),
  ImageUpscaleWithModel: { input: { required: {} } },
  SaveImage: { input: { required: {} } },
}

test('gpuStatus: ComfyUI жив — память и очередь; только GET', async () => {
  const comfy = await fakeComfy()
  const s = await gpuStatus(comfy.url)
  assert.deepEqual(s, { comfy: 'up', device: 'Fake GPU', vramTotalMb: 16384, vramFreeMb: 8192, queueRunning: 1, queuePending: 2 })
  assert.ok(comfy.seen.every((r) => r.startsWith('GET ')))
  await comfy.close()
})

test('gpuStatus: ComfyUI не отвечает — down и пустые поля', async () => {
  const s = await gpuStatus('http://127.0.0.1:9')
  assert.deepEqual(s, { comfy: 'down', device: null, vramTotalMb: null, vramFreeMb: null, queueRunning: 0, queuePending: 0 })
  const { app } = await testApp()
  assert.equal((await app.inject({ url: '/gpu' })).json().comfy, 'down')
})

test('checkPipeline: всё на месте / нет ноды / нет файла модели', async () => {
  const catalog = await loadPipelines(repoPipelines)
  const wf = catalog.items.get('upscale')!.workflow

  let comfy = await fakeComfy(upscaleInfo)
  assert.deepEqual(await checkPipeline(comfy.url, wf), { ok: true, missing: [], reachable: true })
  await comfy.close()

  const { SaveImage: _gone, ...noSave } = upscaleInfo
  comfy = await fakeComfy({ ...noSave, UpscaleModelLoader: loader('model_name', ['другая.pth']) })
  const res = await checkPipeline(comfy.url, wf)
  assert.equal(res.ok, false)
  assert.deepEqual(res.missing, ['модель 4x-UltraSharp.pth (UpscaleModelLoader.model_name)', 'нода SaveImage'])
  assert.ok(comfy.seen.every((r) => r.startsWith('GET ')))
  await comfy.close()

  assert.equal((await checkPipeline('http://127.0.0.1:9', wf)).reachable, false)
})

test('check:pipelines печатает итог по каждому пайплайну', async () => {
  const comfy = await fakeComfy(upscaleInfo)
  const lines: string[] = []
  const code = await run(comfy.url, repoPipelines, (s) => lines.push(s))
  assert.equal(code, 1)
  assert.ok(lines.some((l) => l.startsWith('✓ upscale')))
  assert.ok(lines.some((l) => l.startsWith('✗ brand-banner: не хватает')))
  await comfy.close()

  const down: string[] = []
  assert.equal(await run('http://127.0.0.1:9', repoPipelines, (s) => down.push(s)), 1)
  assert.equal(down.filter((l) => l.includes("ComfyUI не отвечает")).length, repoPipelineCount)
})
