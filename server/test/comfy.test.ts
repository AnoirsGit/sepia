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
  // Все, кроме ролика (шаг 10) и съёмки Unity (шаг 10б): у пайплайна-команды графа нет, и ComfyUI о нём не спрашивают.
  assert.equal(down.filter((l) => l.includes("ComfyUI не отвечает")).length, repoPipelineCount - 2)
  for (const id of ['film', 'unity']) assert.ok(down.some((l) => l.startsWith(`– ${id}: команда`)))
})

// ── большие файлы: срок на тишину, а не на всё тело; 413 — ясная причина ──────────────────────────
import { createServer } from 'node:http'
import { ComfyClient, ComfyError, ComfyUnreachable } from '../src/providers/comfy.ts'

const listen = async (h: Parameters<typeof createServer>[1]) => {
  const s = createServer(h)
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, close: () => { s.closeAllConnections(); return new Promise<void>((r) => s.close(() => r())) } }
}

test('загрузка: медленная, но живая — не обрыв (срок на тишину); multipart с именем и подпапкой', async () => {
  let got = ''
  const srv = await listen(async (req, res) => {
    for await (const c of req) { got += (c as Buffer).toString('latin1'); await new Promise((r) => setTimeout(r, 2)) } // всё тело идёт дольше срока тишины, но байты не замолкают
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"name":"f.png","subfolder":"sepia"}')
  })
  try {
    const big = new Uint8Array(24 * 1024 * 1024) // крупнее буферов сокета: отправка идёт вровень с чтением сервера
    const c = new ComfyClient(srv.url, 10, 400)
    assert.equal(await c.upload(big, 'f.png'), 'sepia/f.png')
    assert.match(got.slice(0, 600), /name="subfolder"[\s\S]*sepia/)
    assert.match(got.slice(0, 600), /name="image"; filename="f\.png"/)
  } finally { await srv.close() }
})

test('загрузка: тишина дольше срока — ComfyUnreachable; 413 — понятная ошибка без повтора', async () => {
  const hang = await listen(() => { /* не отвечает */ })
  const big = await listen((req, res) => { req.resume(); req.on('end', () => { res.writeHead(413); res.end() }) })
  try {
    await assert.rejects(new ComfyClient(hang.url, 10, 100).upload(new Uint8Array(10), 'f.png'), ComfyUnreachable)
    const e = await new ComfyClient(big.url, 10, 1000).upload(new Uint8Array(10), 'f.png').catch((x) => x)
    assert.ok(e instanceof ComfyError && !(e instanceof ComfyUnreachable))
    assert.match(e.message, /файл больше, чем принимает загрузка ComfyUI \(--max-upload-size\)/)
    assert.equal(e.failure, 'input_too_large')
  } finally { await hang.close(); await big.close() }
})

test('скачивание: тело идёт дольше срока, но без пауз — целиком; замолчало посреди — ComfyUnreachable', async () => {
  const slow = await listen(async (_req, res) => {
    res.writeHead(200)
    for (let i = 0; i < 8; i++) { res.write(Buffer.alloc(10, i)); await new Promise((r) => setTimeout(r, 30)) }
    res.end()
  })
  const stall = await listen((_req, res) => { res.writeHead(200); res.write('x') })
  const f = { filename: 'a.png', subfolder: '', type: 'output' }
  try {
    assert.equal((await new ComfyClient(slow.url, 10, 150).download(f)).length, 80)
    await assert.rejects(new ComfyClient(stall.url, 10, 100).download(f), ComfyUnreachable)
  } finally { await slow.close(); await stall.close() }
})
