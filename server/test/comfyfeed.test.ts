// Результаты ComfyUI в ленте: список пачками из корня `comfy`, PNG-блоки, «что внутри» без чужих ключей.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'
import { mkdir, mkdtemp, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { comfyPage, extractMeta, groupBatches, isOwnFolder, parseCursor, readPngText } from '../src/comfyfeed.ts'
import { repoPipelines } from './helpers.ts'

const chunk = (type: string, data: Buffer) => {
  const h = Buffer.alloc(8)
  h.writeUInt32BE(data.length, 0)
  h.write(type, 4, 'latin1')
  return Buffer.concat([h, data, Buffer.alloc(4)]) // CRC не проверяем
}
const text = (k: string, v: string) => chunk('tEXt', Buffer.concat([Buffer.from(k, 'latin1'), Buffer.from([0]), Buffer.from(v, 'latin1')]))
const ihdr = (w: number, h: number) => { const b = Buffer.alloc(13); b.writeUInt32BE(w, 0); b.writeUInt32BE(h, 4); b[8] = 8; b[9] = 2; return chunk('IHDR', b) }
const png = (...extra: Buffer[]) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ihdr(64, 32), ...extra, chunk('IDAT', Buffer.from([1, 2, 3])), chunk('IEND', Buffer.alloc(0))])
const reader = (b: Buffer) => async (pos: number, len: number) => b.subarray(pos, pos + len)

const GRAPH = {
  '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: 'sdxl/juggernaut.safetensors' } },
  '2': { class_type: 'LoraLoader', inputs: { lora_name: 'detail.safetensors', strength_model: 0.7, strength_clip: 0.7, model: ['1', 0] } },
  '3': { class_type: 'KSampler', inputs: { seed: 12345, steps: 28, cfg: 6, model: ['2', 0] } },
  '9': { class_type: 'SaveImage', inputs: { filename_prefix: 'x', api_key_comfy_org: 'SECRET-KEY-IN-NODE' } },
}
const SECRET = 'tok_live_SECRET_TOKEN_123'

test('PNG: текстовые блоки tEXt, zTXt и iTXt читаются, чужие блоки пропускаются', async () => {
  const z = chunk('zTXt', Buffer.concat([Buffer.from('zk'), Buffer.from([0, 0]), deflateSync(Buffer.from('сжато'))]))
  const i = chunk('iTXt', Buffer.concat([Buffer.from('ik'), Buffer.from([0, 0, 0, 0, 0]), Buffer.from('юникод', 'utf8')]))
  const b = png(chunk('pHYs', Buffer.alloc(9)), text('prompt', '{"a":1}'), z, i)
  const t = await readPngText(reader(b), b.length)
  assert.equal(t.prompt, '{"a":1}')
  assert.equal(t.zk, 'сжато')
  assert.equal(t.ik, 'юникод')
})

test('PNG: не PNG и обрезанный файл — пусто, без исключения', async () => {
  const junk = Buffer.from('это не картинка вовсе, просто текст')
  assert.deepEqual(await readPngText(reader(junk), junk.length), {})
  const cut = png(text('prompt', 'x')).subarray(0, 40)
  assert.deepEqual(await readPngText(reader(cut), cut.length), {})
})

test('мета: модель, LoRA, сид, шаги — и ничего лишнего', () => {
  const m = extractMeta(JSON.stringify(GRAPH))
  assert.deepEqual(m, { hasGraph: true, model: 'sdxl/juggernaut.safetensors', loras: [{ name: 'detail.safetensors', strength: 0.7 }], seed: 12345, steps: 28 })
  assert.equal(JSON.stringify(m).includes('SECRET'), false)
})

test('мета: сид по ссылке на другую ноду; обёртка {prompt, extra_data} — токены не читаются', () => {
  const g = { '1': { class_type: 'RandomNoise', inputs: { noise_seed: 777 } }, '2': { class_type: 'SamplerCustom', inputs: { noise_seed: ['1', 0], steps: 20 } } }
  assert.equal(extractMeta(JSON.stringify(g)).seed, 777)
  const wrapped = extractMeta(JSON.stringify({ prompt: GRAPH, extra_data: { api_key_comfy_org: SECRET, extra_pnginfo: { token: SECRET } } }))
  assert.equal(wrapped.hasGraph, true)
  assert.equal(JSON.stringify(wrapped).includes(SECRET), false)
  assert.deepEqual(Object.keys(wrapped).sort(), ['hasGraph', 'loras', 'model', 'seed', 'steps'])
})

test('мета: нет графа или он не граф — hasGraph false', () => {
  assert.deepEqual(extractMeta(undefined), { hasGraph: false })
  assert.deepEqual(extractMeta('не json'), { hasGraph: false })
  assert.deepEqual(extractMeta('{"nodes":[]}'), { hasGraph: false })
})

test('пачки: 30 секунд в одной папке — одна пачка, другая папка — отдельная', () => {
  const f = (folder: string, s: number) => ({ folder, mtimeMs: s * 1000 })
  const b = groupBatches([f('', 1000), f('', 990), f('', 975), f('', 900), f('x', 995), f('', 899)])
  assert.deepEqual(b.map((x) => [x.folder, x.items.length]), [['', 3], ['x', 1], ['', 2]], 'разрыв 15 с держит, 75 с — рвёт')
  assert.equal(b[0]!.at, 1_000_000)
})

test('папки sepia* — свои', () => {
  assert.equal(isOwnFolder('sepia'), true)
  assert.equal(isOwnFolder('sepia-test'), true)
  assert.equal(isOwnFolder('ComfyUI'), false)
})

// ── HTTP ────────────────────────────────────────────────────────────────────────────────────────

let app: ReturnType<typeof buildApp>
let base: string
const NOW = Date.now()
const put = async (rel: string, data: Buffer, ageSec: number) => {
  const p = join(base, 'comfy', rel)
  await mkdir(join(p, '..'), { recursive: true })
  await writeFile(p, data)
  const t = new Date(NOW - ageSec * 1000)
  await utimes(p, t, t)
}
const get = (url: string) => app.inject({ method: 'GET', url })

before(async () => {
  base = await mkdtemp(join(tmpdir(), 'sepia-cfeed-'))
  const good = png(text('prompt', JSON.stringify(GRAPH)), text('extra_data', JSON.stringify({ api_key_comfy_org: SECRET })), text('workflow', '{"nodes":[]}'))
  await put('ComfyUI_00003_.png', good, 10) // три файла подряд — одна пачка
  await put('ComfyUI_00002_.png', png(), 20)
  await put('ComfyUI_00001_.png', png(), 30)
  await put('old/a.png', png(), 3600)
  await put('old/b.png', png(), 3590) // старая пачка в подпапке
  await put('sepia/mine.png', png(), 5) // свои — не показываем
  await put('sepia-test/mine2.png', png(), 6)
  await put('notes.txt', Buffer.from('x'), 1)
  await put('.hidden/h.png', png(), 2)
  await mkdir(join(base, 'outside'))
  await writeFile(join(base, 'outside', 'secret.png'), png(text('prompt', JSON.stringify(GRAPH))))
  await symlink(join(base, 'outside'), join(base, 'comfy', 'evil')) // папка-ссылка наружу
  await symlink(join(base, 'outside', 'secret.png'), join(base, 'comfy', 'leak.png'))
  const rootsFile = join(base, 'roots.json')
  await writeFile(rootsFile, JSON.stringify([
    { id: 'outputs', label: 'Результаты', path: join(base, 'data', 'outputs'), mode: 'rw' },
    { id: 'comfy', label: 'ComfyUI output', path: join(base, 'comfy'), mode: 'ro' },
  ]))
  const config = loadConfig({ SEPIA_ROOTS: rootsFile, DATA_DIR: join(base, 'data'), PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(base, 'nodist') })
  app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
})

test('список: новые первыми, пачки, без sepia*, скрытого, не-медиа и ссылок наружу', async () => {
  const r = await get('/comfy/results')
  assert.equal(r.statusCode, 200)
  const page = r.json()
  assert.equal(page.available, true)
  assert.equal(page.next, null)
  assert.deepEqual(page.batches.map((b: { folder: string; items: unknown[] }) => [b.folder, b.items.length]), [['', 3], ['old', 2]])
  const names = page.batches.flatMap((b: { items: Array<{ name: string }> }) => b.items.map((i) => i.name))
  assert.deepEqual(names, ['ComfyUI_00003_.png', 'ComfyUI_00002_.png', 'ComfyUI_00001_.png', 'b.png', 'a.png'])
  const first = page.batches[0].items[0]
  assert.equal(first.fsItem, 'fs:comfy/ComfyUI_00003_.png')
  assert.deepEqual([first.width, first.height, first.kind], [64, 32, 'image'])
  assert.match(first.thumb, /^\/fs\/thumb\?root=comfy&path=ComfyUI_00003_\.png/)
  assert.equal(page.batches[1].items[0].fsItem, 'fs:comfy/old/b.png')
})

test('список: страницы по limit, пачка не рвётся на границе, before ведёт дальше', async () => {
  const a = (await get('/comfy/results?limit=2')).json()
  assert.equal(a.batches[0].items.length, 3, 'третий файл пачки доехал вместе с первыми двумя')
  assert.ok(a.next)
  const b = (await get(`/comfy/results?limit=2&before=${a.next}`)).json()
  assert.deepEqual(b.batches.map((x: { items: unknown[] }) => x.items.length), [2])
  assert.equal(b.next, null)
  assert.equal((await get('/comfy/results?before=abc')).statusCode, 400)
})

test('мета: из PNG только модель, LoRA, сид, шаги; токены из extra_data и из нод не отдаются', async () => {
  const r = await get(`/comfy/results/meta?item=${encodeURIComponent('fs:comfy/ComfyUI_00003_.png')}`)
  assert.equal(r.statusCode, 200)
  assert.deepEqual(r.json(), { hasGraph: true, model: 'sdxl/juggernaut.safetensors', loras: [{ name: 'detail.safetensors', strength: 0.7 }], seed: 12345, steps: 28 })
  for (const bad of ['SECRET', 'extra_data', 'api_key', 'token', 'workflow']) assert.equal(r.body.includes(bad), false, bad)
  const none = await get(`/comfy/results/meta?item=${encodeURIComponent('fs:comfy/ComfyUI_00001_.png')}`)
  assert.deepEqual(none.json(), { hasGraph: false })
})

test('мета: ссылка наружу, «..», скрытое, чужой корень и мусор — отказ', async () => {
  const m = (item: string) => get(`/comfy/results/meta?item=${encodeURIComponent(item)}`)
  assert.equal((await m('fs:comfy/leak.png')).statusCode, 404)
  assert.equal((await m('fs:comfy/evil/secret.png')).statusCode, 404)
  assert.equal((await m('fs:comfy/../outside/secret.png')).statusCode, 400)
  assert.equal((await m('fs:comfy/.hidden/h.png')).statusCode, 400)
  assert.equal((await m('fs:outputs/x.png')).statusCode, 400)
  assert.equal((await m('не fs')).statusCode, 404)
  assert.equal((await m('fs:comfy/нет.png')).statusCode, 404)
})

test('корня comfy нет в roots.json — пустая лента, а не ошибка', async () => {
  const rootsFile = join(base, 'roots2.json')
  await writeFile(rootsFile, JSON.stringify([{ id: 'outputs', label: 'Результаты', path: join(base, 'data', 'outputs'), mode: 'rw' }]))
  const config = loadConfig({ SEPIA_ROOTS: rootsFile, DATA_DIR: join(base, 'data'), PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(base, 'nodist') })
  const a2 = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: null })
  assert.deepEqual((await a2.inject({ method: 'GET', url: '/comfy/results' })).json(), { available: false, batches: [], next: null })
})

test('курсор: файлы из разных папок с одинаковым mtime на границе страницы не теряются', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-cursor-'))
  const same = new Date(Date.now() - 3_600_000)
  for (const f of ['x/a.png', 'y/b.png', 'z/c.png']) {
    await mkdir(join(dir, f.split('/')[0]!), { recursive: true })
    await writeFile(join(dir, f), png())
    await utimes(join(dir, f), same, same)
  }
  const root = { id: 'comfy', label: 'c', path: dir, mode: 'ro' } as Parameters<typeof comfyPage>[0]
  const seen: string[] = []
  let cur: string | null = null
  for (let i = 0; i < 6; i++) {
    const page: Awaited<ReturnType<typeof comfyPage>> = await comfyPage(root, 1, cur === null ? null : parseCursor(cur))
    seen.push(...page.batches.flatMap((b) => b.items.map((x) => x.name)))
    if (!page.next) break
    cur = page.next
  }
  assert.deepEqual(seen.sort(), ['a.png', 'b.png', 'c.png'])
  assert.equal(parseCursor('abc'), null)
  assert.deepEqual(parseCursor('12|x/a.png'), { ms: 12, rel: 'x/a.png' })
})
