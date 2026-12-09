// Путь (б) без карты: граф собирается по заголовкам нод, ComfyUI подменён — задача ставится и ждётся по номеру.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildGraph, imageKey, runComfy, type ArtStyle } from '../src/art/comfy.ts'
import graphJson from '../art/krea2-t2i.api.json' with { type: 'json' }
import styleJson from '../art/style.json' with { type: 'json' }

const style: ArtStyle = styleJson
const job = { prompt: 'Two neighbours reach for one salt jar on a shared kitchen shelf.', seed: 7 }

test('граф: промпт = префикс + сцена + суффикс, seed, размер, модель; шаблон не меняется', () => {
  const before = JSON.stringify(graphJson)
  const graph = buildGraph(graphJson, style, job, 'sepia-video/x')
  assert.equal(JSON.stringify(graphJson), before)
  const by = (title: string) => Object.values(graph).find((n) => n._meta?.title === title)!.inputs
  assert.equal(by('Positive').text, `${style.prefix} ${job.prompt} ${style.suffix}`)
  assert.equal(by('KSampler').seed, 7)
  assert.equal(by('Latent').width, style.width)
  assert.equal(by('Model').unet_name, style.model)
  assert.equal(by('Save').filename_prefix, 'sepia-video/x')
  assert.notEqual(imageKey(style, job), imageKey(style, { ...job, seed: 8 }))
})

test('runComfy: своя задача по номеру, картинка через /view; не дождались — снимаем только свою', async () => {
  const calls: string[] = []
  let polls = 0
  const fake = (async (url: string, init?: RequestInit) => {
    const path = url.replace('http://comfy', '')
    calls.push(`${init?.method ?? 'GET'} ${path.split('?')[0]}`)
    if (path === '/prompt') return Response.json({ prompt_id: 'p1' })
    if (path === '/history/p1') return Response.json(++polls < 2 ? {} : { p1: { outputs: { '10': { images: [{ filename: 'a.png', subfolder: 's', type: 'output' }] } } } })
    if (path.startsWith('/view')) return new Response(new Uint8Array([1, 2, 3]))
    return new Response('нет', { status: 404 })
  }) as typeof fetch
  const graph = buildGraph(graphJson, style, job, 'x')
  assert.deepEqual([...(await runComfy('http://comfy', graph, { fetch: fake, pollMs: 1 }))], [1, 2, 3])
  assert.deepEqual(calls, ['POST /prompt', 'GET /history/p1', 'GET /history/p1', 'GET /view'])
  assert.ok(!calls.some((c) => c.includes('interrupt') || c.includes('free')))

  calls.length = 0
  polls = -1000
  await assert.rejects(runComfy('http://comfy', graph, { fetch: fake, pollMs: 1, timeoutMs: 5 }), /не готова/)
  assert.equal(calls.at(-1), 'POST /api/jobs/p1/cancel')
})
