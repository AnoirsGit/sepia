import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { canonical } from '../src/quote.ts'
import { repoPipelineCount, repoPipelines, testApp } from './helpers.ts'
import { graphHash } from '../src/estimate.ts'
import { loadPipelines } from '../src/pipelines.ts'

const quote = async (app: Awaited<ReturnType<typeof testApp>>['app'], body: unknown) =>
  app.inject({ method: 'POST', url: '/quote', payload: body as object })

test('/quote: секунды = estSeconds × число элементов, кредиты = секунды', async () => {
  const { app } = await testApp()
  const three = await quote(app, { pipelineId: 'upscale', params: { model: '4xLSDIR.pth' }, items: ['a.png', 'b.png', 'c.png'] })
  assert.equal(three.statusCode, 200)
  const q = three.json()
  assert.equal(q.seconds, 24)
  assert.equal(q.credits, 24)
  assert.equal(q.steps, 3)
  assert.equal(q.basis, 'manifest')
  assert.equal(q.samples, 0)
  // Отпечаток: отсортированный JSON того, что будет запущено. С шага 5 в нём ещё отпечаток графа пайплайна.
  const graph = graphHash((await loadPipelines(repoPipelines)).items.get('upscale')!.workflow)
  const expected = createHash('sha256').update(`{"graph":"${graph}","items":["a.png","b.png","c.png"],"params":{"model":"4xLSDIR.pth"},"pipelineId":"upscale"}`).digest('hex')
  assert.equal(q.paramsHash, expected)
  assert.equal(q.perStep, undefined, 'разбивка по шагам — внутренняя, в ответ не идёт')
  // Лимит, с которым сервер сравнит оценку: форма по нему решает, спрашивать ли согласие, и своего числа не держит.
  assert.equal(q.budget, 600, 'лимит не назван — берётся общий лимит сервера')
  const own = (await quote(app, { pipelineId: 'upscale', params: { model: '4xLSDIR.pth' }, items: ['a.png'], budgetCredits: 5 })).json()
  assert.equal(own.budget, 5, 'назван в запросе — он и есть лимит')
  assert.equal(own.paramsHash === (await quote(app, { pipelineId: 'upscale', params: { model: '4xLSDIR.pth' }, items: ['a.png'] })).json().paramsHash, true, 'лимит в отпечаток не входит: согласие несёт свой потолок цены')

  const one = (await quote(app, { pipelineId: 'product-scene', params: { image: 'x.png', prompt: 'шёлк' } })).json()
  assert.equal(one.seconds, 50)
  assert.equal(one.steps, 1)
})

test('хэш не зависит от порядка ключей, но зависит от значений', () => {
  assert.equal(canonical({ b: 1, a: { d: 2, c: 3 } }), canonical({ a: { c: 3, d: 2 }, b: 1 }))
  assert.notEqual(canonical({ a: 1 }), canonical({ a: 2 }))
})

test('/quote: bad_params и not_found', async () => {
  const { app } = await testApp()
  const cases: Array<[unknown, number, RegExp]> = [
    [{ pipelineId: 'product-scene', params: { prompt: 'x' } }, 400, /обязательного параметра «image»/],
    [{ pipelineId: 'product-scene', params: { image: 'x.png', prompt: 'x', width: 100 } }, 400, /меньше 512/],
    [{ pipelineId: 'product-scene', params: { image: 'x.png', prompt: 'x', width: 'широко' } }, 400, /целым числом/],
    [{ pipelineId: 'upscale', params: { image: 'x.png', model: 'нет.pth' } }, 400, /нет среди моделей вида «upscale»/],
    [{ pipelineId: 'upscale', params: { image: 'x.png', лишний: 1 } }, 400, /лишний параметр/],
    [{ pipelineId: 'нет-такого', params: {} }, 404, /Нет пайплайна/],
  ]
  for (const [body, status, re] of cases) {
    const res = await quote(app, body)
    assert.equal(res.statusCode, status, JSON.stringify(body))
    assert.equal(res.json().error, status === 404 ? 'not_found' : 'bad_params')
    assert.match(res.json().message, re)
  }
})

test('/pipelines и /pipelines/:id', async () => {
  const { app } = await testApp()
  assert.equal((await app.inject({ url: '/pipelines' })).json().length, repoPipelineCount)
  assert.equal((await app.inject({ url: '/api/pipelines' })).json().length, repoPipelineCount)
  assert.equal((await app.inject({ url: '/pipelines/upscale' })).json().id, 'upscale')
  const miss = await app.inject({ url: '/pipelines/нет' })
  assert.equal(miss.statusCode, 404)
  assert.equal(miss.json().error, 'not_found')
})

test('заглушек больше нет: согласие и поток событий без базы отвечают «не готово», а не 501', async () => {
  const { app } = await testApp()
  for (const [method, url] of [['POST', '/runs/abc/approve'], ['GET', '/runs/abc/events']] as const) {
    const res = await app.inject({ method, url, ...(method === 'POST' ? { payload: { paramsHash: 'x' } } : {}) })
    assert.equal(res.statusCode, 503, `${method} ${url}`)
    assert.equal(res.json().error, 'not_ready')
  }
})

test('/health без базы: сервер жив, db down; неизвестный адрес — not_found', async () => {
  const { app } = await testApp()
  assert.deepEqual((await app.inject({ url: '/health' })).json(), { ok: true, version: '0.0.0', db: 'down' })
  const res = await app.inject({ url: '/nowhere' })
  assert.equal(res.statusCode, 404)
  assert.equal(res.json().error, 'not_found')
})

test('/health с недоступной базой в пуле — тоже db down, без падения', async () => {
  const { createPool } = await import('../src/db.ts')
  const { buildApp } = await import('../src/app.ts')
  const { loadPipelines } = await import('../src/pipelines.ts')
  const { loadConfig } = await import('../src/config.ts')
  const { repoPipelines } = await import('./helpers.ts')
  const config = loadConfig({ PIPELINES_DIR: repoPipelines })
  const pool = createPool('postgres://x:x@127.0.0.1:9/x')
  const app = buildApp({ config, catalog: await loadPipelines(config.pipelinesDir), pool })
  assert.equal((await app.inject({ url: '/health' })).json().db, 'down')
  await pool.end()
})

test('/quote с vary: шагов файлы × значения, хэш зависит от vary', async () => {
  const { app } = await testApp()
  const base = { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] }
  const two = await quote(app, { ...base, vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth'] } })
  assert.equal(two.statusCode, 200) // model в params не нужен, он варьируется
  const q = two.json()
  assert.equal(q.steps, 6)
  assert.equal(q.seconds, 8 * 6)
  assert.equal(q.credits, q.seconds)
  const other = (await quote(app, { ...base, vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } })).json()
  assert.notEqual(q.paramsHash, other.paramsHash)
  assert.notEqual(other.paramsHash, (await quote(app, base)).json().paramsHash)
  // без items — один файл на вариант
  assert.equal((await quote(app, { pipelineId: 'upscale', params: { image: 'a.png' }, vary: { param: 'model', values: ['4xLSDIR.pth', 'RealESRGAN_x4plus.pth'] } })).json().steps, 2)
})

test('/quote с vary: bad_params', async () => {
  const { app } = await testApp()
  const p = { pipelineId: 'product-scene', params: { image: 'x.png', prompt: 'x' } }
  const cases: Array<[unknown, RegExp]> = [
    [{ ...p, vary: { param: 'нет', values: [1, 2] } }, /нет параметра/],
    [{ ...p, vary: { param: 'prompt', values: ['a', 'b'] } }, /нельзя сравнивать/],
    [{ ...p, vary: { param: 'seed', values: [1] } }, /от 2 до 12/],
    [{ ...p, vary: { param: 'seed', values: Array.from({ length: 13 }, (_, i) => i) } }, /от 2 до 12/],
    [{ ...p, vary: { param: 'seed', values: [1, 1] } }, /повторяются/],
    [{ ...p, vary: { param: 'width', values: [512, 4000] } }, /больше 1536/],
    [{ ...p, vary: { param: 'width', values: [512, 'x'] } }, /целым числом/],
    [{ pipelineId: 'upscale', params: { image: 'a.png' }, vary: { param: 'model', values: ['4xLSDIR.pth', 'нет.pth'] } }, /нет среди моделей вида «upscale»/],
    [{ ...p, vary: 5 }, /vary должен быть/],
  ]
  for (const [body, re] of cases) {
    const res = await quote(app, body)
    assert.equal(res.statusCode, 400, JSON.stringify(body))
    assert.match(res.json().message, re)
  }
})
