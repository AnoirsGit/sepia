// Шаг 1д: проводник по корням, места, входы `fs:` и «имя занято → пропустить».
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer, type Server } from 'node:http'
import { existsSync, readdirSync, utimesSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { claim } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { makeQuote } from '../src/quote.ts'
import { ComfyClient } from '../src/providers/comfy.ts'
import { repoPipelines } from './helpers.ts'
import { upscaledPng, uploadedBytes } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

let db: TestDb | null = null
let catalog: Catalog
let base: string // tmp: src (ro), more (rw), outside (чужое)
let dataDir: string
let app: ReturnType<typeof buildApp>
let config: ReturnType<typeof loadConfig>

/** ffmpeg делает настоящие файлы: превью проверяем на них, а не на подделках. */
const makeVideo = (p: string) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=64x48:d=1', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', p])
const makePng = (p: string) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=200x100', '-frames:v', '1', p])

before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  base = await mkdtemp(join(tmpdir(), 'sepia-fold-'))
  dataDir = join(base, 'data')
  for (const d of ['src', 'src/лето', 'src/пусто', 'more', 'outside', 'data']) await mkdir(join(base, d), { recursive: true })
  makePng(join(base, 'src', 'a.png'))
  await writeFile(join(base, 'src', 'b.jpg'), PNG)
  await writeFile(join(base, 'src', 'notes.txt'), 'не медиа')
  await writeFile(join(base, 'src', '.hidden.png'), PNG)
  await writeFile(join(base, 'src', 'лето', '1.png'), PNG)
  await writeFile(join(base, 'src', 'лето', '2.png'), PNG)
  makeVideo(join(base, 'src', 'clip.mp4'))
  await writeFile(join(base, 'outside', 'secret.png'), PNG)
  await symlink(join(base, 'outside'), join(base, 'src', 'evil')) // папка-ссылка наружу
  await symlink(join(base, 'outside', 'secret.png'), join(base, 'src', 'leak.png')) // файл-ссылка наружу
  const rootsFile = join(base, 'roots.json')
  await writeFile(rootsFile, JSON.stringify([
    { id: 'outputs', label: 'Результаты', path: join(dataDir, 'outputs'), mode: 'rw' },
    { id: 'src', label: 'Исходники', path: join(base, 'src'), mode: 'ro' },
    { id: 'more', label: 'Ещё одна', path: join(base, 'more'), mode: 'rw' },
  ]))
  config = loadConfig({ SEPIA_ROOTS: rootsFile, DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(base, 'nodist') })
  app = buildApp({ config, catalog, pool: db?.pool ?? null })
})
after(async () => { await db?.drop() })

const get = async (url: string) => app.inject({ method: 'GET', url })
const post = async (url: string, body: unknown) => app.inject({ method: 'POST', url, payload: body as object })
const qs = (o: Record<string, string>) => new URLSearchParams(o).toString()

// ── список ────────────────────────────────────────────────────────────────────────────────────

test('список: папки сверху, только медиа, скрытое и чужие типы не видны, у папки — число медиа', async () => {
  const res = await get(`/fs/list?${qs({ root: 'src', path: '' })}`)
  assert.equal(res.statusCode, 200)
  const l = res.json()
  assert.equal(l.mode, 'ro')
  assert.deepEqual(l.entries.map((e: { name: string }) => e.name), ['лето', 'пусто', 'a.png', 'b.jpg', 'clip.mp4'], 'ссылки наружу, .hidden и notes.txt не показаны')
  assert.deepEqual(l.entries.map((e: { kind: string }) => e.kind), ['dir', 'dir', 'image', 'image', 'video'])
  assert.equal(l.entries[0].media, 2)
  assert.equal(l.entries[1].media, 0)
  assert.ok(l.entries[2].size > 0 && !Number.isNaN(Date.parse(l.entries[2].mtime)))
  assert.ok(l.freeBytes === null || l.freeBytes > 0)
})

test('список: корня ещё нет на диске — пустой корень, а не ошибка', async () => {
  const res = await get(`/fs/list?${qs({ root: 'outputs', path: '' })}`)
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json().entries, [])
})

test('список: вложенная папка, «..», скрытое, чужой корень, файл вместо папки', async () => {
  assert.equal((await get(`/fs/list?${qs({ root: 'src', path: 'лето' })}`)).json().entries.length, 2)
  assert.equal((await get(`/fs/list?${qs({ root: 'src', path: '../outside' })}`)).statusCode, 400)
  assert.equal((await get(`/fs/list?${qs({ root: 'src', path: '.hidden.png' })}`)).statusCode, 400)
  assert.equal((await get(`/fs/list?${qs({ root: 'нет', path: '' })}`)).statusCode, 404)
  assert.equal((await get(`/fs/list?${qs({ root: 'src', path: 'a.png' })}`)).statusCode, 404)
})

test('симлинк наружу: список папки-ссылки, превью и файл за ней — отказ, как и ссылка на файл', async () => {
  assert.equal((await get(`/fs/list?${qs({ root: 'src', path: 'evil' })}`)).statusCode, 404)
  assert.equal((await get(`/fs/thumb?${qs({ root: 'src', path: 'evil/secret.png' })}`)).statusCode, 404)
  assert.equal((await get(`/fs/thumb?${qs({ root: 'src', path: 'leak.png' })}`)).statusCode, 404)
  assert.equal((await get(`/fs/file?${qs({ root: 'src', path: 'leak.png' })}`)).statusCode, 404)
})

// ── создание папки ────────────────────────────────────────────────────────────────────────────

test('mkdir: в rw-корне создаёт, в ro — 403, «..» и мусор — 400, ссылка наружу — 404', async () => {
  const ok = await post('/fs/mkdir', { root: 'more', path: 'клиент/баннеры' })
  assert.equal(ok.statusCode, 201)
  assert.ok(existsSync(join(base, 'more', 'клиент', 'баннеры')))
  assert.equal((await post('/fs/mkdir', { root: 'src', path: 'новая' })).statusCode, 403)
  assert.equal(existsSync(join(base, 'src', 'новая')), false)
  assert.equal((await post('/fs/mkdir', { root: 'more', path: '../x' })).statusCode, 400)
  assert.equal((await post('/fs/mkdir', { root: 'more', path: 'a:b' })).statusCode, 400)
  assert.equal((await post('/fs/mkdir', { root: 'more', path: '' })).statusCode, 400)
  assert.equal((await post('/fs/mkdir', { root: 'нет', path: 'x' })).statusCode, 404)
})

// ── превью ────────────────────────────────────────────────────────────────────────────────────

test('превью: JPEG для картинки и кадр видео; кэш по пути, размеру и времени правки', async () => {
  const dir = join(dataDir, 'thumbs')
  const a = await get(`/fs/thumb?${qs({ root: 'src', path: 'a.png' })}`)
  assert.equal(a.statusCode, 200)
  assert.equal(a.headers['content-type'], 'image/jpeg')
  assert.deepEqual([...a.rawPayload.subarray(0, 3)], [0xff, 0xd8, 0xff])
  const v = await get(`/fs/thumb?${qs({ root: 'src', path: 'clip.mp4' })}`)
  assert.equal(v.statusCode, 200)
  assert.equal(v.headers['content-type'], 'image/jpeg')
  assert.equal(readdirSync(dir).length, 2)
  await get(`/fs/thumb?${qs({ root: 'src', path: 'a.png' })}`)
  assert.equal(readdirSync(dir).length, 2, 'повтор берёт из кэша')
  utimesSync(join(base, 'src', 'a.png'), new Date(), new Date(Date.now() + 5000))
  await get(`/fs/thumb?${qs({ root: 'src', path: 'a.png' })}`)
  assert.equal(readdirSync(dir).length, 3, 'файл тронули — ключ другой, превью новое')
  assert.equal((await get(`/fs/thumb?${qs({ root: 'src', path: 'notes.txt' })}`)).statusCode, 404, 'не медиа')
  assert.equal((await get(`/fs/thumb?${qs({ root: 'src', path: 'a.png', size: '5000' })}`)).statusCode, 400)
})

// ── места ─────────────────────────────────────────────────────────────────────────────────────

test('места: избранное — добавить, дубль не плодит, удалить; недавние — из save прошлых прогонов', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const add = await post('/fs/places', { root: 'src', path: 'лето', label: 'Лето' })
  assert.equal(add.statusCode, 201)
  const again = await post('/fs/places', { root: 'src', path: 'лето', label: 'Лето 2' })
  assert.equal(again.json().id, add.json().id)
  assert.equal((await post('/fs/places', { root: 'src', path: 'нет-такой' })).statusCode, 404)
  assert.equal((await post('/fs/places', { root: 'src', path: 'evil' })).statusCode, 404, 'ссылка наружу не станет избранным')
  assert.equal((await post('/fs/places', { root: 'src', path: 'a.png' })).statusCode, 404, 'файл — не папка')
  assert.equal((await post('/fs/places', { root: 'src', path: '' })).statusCode, 400)
  await createRun(db.pool, catalog.items.get('upscale')!.pipeline, { pipelineId: 'upscale', params: {}, items: ['a.png'], save: { root: 'more', dir: 'клиент/баннеры' } }, 600)
  const p = (await get('/fs/places')).json()
  assert.deepEqual(p.roots.map((r: { id: string }) => r.id), ['outputs', 'src', 'more'])
  assert.deepEqual(p.favourites.map((f: { label: string }) => f.label), ['Лето 2'])
  assert.deepEqual(p.recent.map((r: { root: string; path: string }) => `${r.root}:${r.path}`), ['more:клиент/баннеры'])
  assert.equal((await app.inject({ method: 'DELETE', url: `/fs/places/${add.json().id}` })).statusCode, 204)
  assert.equal((await app.inject({ method: 'DELETE', url: `/fs/places/${add.json().id}` })).statusCode, 404)
  assert.deepEqual((await get('/fs/places')).json().favourites, [])
})

// ── save: корень и режим ──────────────────────────────────────────────────────────────────────

const quoteBody = (extra: object) => ({ pipelineId: 'upscale', params: {}, items: ['x.png'], ...extra })

test('save.root: ro-корень, неизвестный корень и мусор в onTaken — отказ; rw принимается; старая строка dir работает', async () => {
  const bad = async (save: object) => (await post('/quote', quoteBody({ save }))).json()
  assert.match((await bad({ root: 'src' })).message, /только для чтения/)
  assert.match((await bad({ root: 'нет' })).message, /нет корня/)
  assert.match((await bad({ onTaken: 'затереть' })).message, /onTaken/)
  assert.equal((await post('/quote', quoteBody({ save: { root: 'more', dir: 'a', onTaken: 'skip' } }))).statusCode, 200)
  assert.equal((await post('/quote', quoteBody({ save: { dir: 'старый/вид' } }))).statusCode, 200)
})

test('план: root в ответе, а при onTaken=skip занятое имя помечено skip и не получает -2', async () => {
  await writeFile(join(base, 'more', 'x__upscale.png'), PNG)
  const plan = (await post('/outputs/plan', quoteBody({ save: { root: 'more', onTaken: 'skip' } }))).json()
  assert.equal(plan.rootId, 'more')
  assert.deepEqual(plan.files.map((f: { path: string; skip?: boolean }) => [f.path, f.skip]), [['x__upscale.png', true]])
  const suffix = (await post('/outputs/plan', quoteBody({ save: { root: 'more' } }))).json()
  assert.deepEqual(suffix.files.map((f: { path: string }) => f.path), ['x__upscale-2.png'])
})

// ── входы fs: ─────────────────────────────────────────────────────────────────────────────────

test('fs: файл и папка в items: папка раскрывается в файлы, число шагов и хеш считаются по ним', async () => {
  const q = (await post('/quote', quoteBody({ items: ['fs:src/a.png', 'fs:src/лето'] }))).json()
  assert.equal(q.steps, 3)
  const plan = (await post('/outputs/plan', quoteBody({ items: ['fs:src/a.png', 'fs:src/лето'] }))).json()
  assert.deepEqual(plan.files.map((f: { item: string }) => f.item), ['fs:src/a.png', 'fs:src/лето/1.png', 'fs:src/лето/2.png'])
  assert.deepEqual(plan.files.map((f: { path: string }) => f.path), ['a__upscale.png', '1__upscale.png', '2__upscale.png'], '{name} — имя файла, не «fs:…»')
})

test('fs: чужое — отказ: ссылка наружу, «..», не медиа, неизвестный корень, пустая папка', async () => {
  for (const item of ['fs:src/leak.png', 'fs:src/evil/secret.png', 'fs:src/../outside/secret.png', 'fs:src/notes.txt', 'fs:нет/a.png', 'fs:src/пусто', 'fs:src', 'fs:src/нет.png', 'fs:плохо']) {
    const res = await post('/quote', quoteBody({ items: [item] }))
    assert.equal(res.statusCode, 400, item)
  }
})

test('fs: папка больше 500 файлов — отказ, как у архива', async () => {
  const big = join(base, 'src', 'много')
  await mkdir(big)
  await Promise.all(Array.from({ length: 501 }, (_, i) => writeFile(join(big, `f${i}.png`), PNG)))
  const res = await post('/quote', quoteBody({ items: ['fs:src/много'] }))
  assert.equal(res.statusCode, 400)
  assert.match(res.json().message, /больше 500/)
  await writeFile(join(big, 'f0.png'), PNG)
})

test('хеш оценки зависит от размера и времени правки входов fs:', () => {
  const p = catalog.items.get('upscale')!.pipeline
  const req = { pipelineId: 'upscale', params: {}, items: ['fs:src/a.png'] }
  const h = (m?: Record<string, { size: number; mtime: number }>) => makeQuote(p, req, m).paramsHash
  assert.equal(h({ 'fs:src/a.png': { size: 10, mtime: 1 } }), h({ 'fs:src/a.png': { size: 10, mtime: 1 } }))
  assert.notEqual(h({ 'fs:src/a.png': { size: 10, mtime: 1 } }), h({ 'fs:src/a.png': { size: 11, mtime: 1 } }))
  assert.notEqual(h({ 'fs:src/a.png': { size: 10, mtime: 1 } }), h({ 'fs:src/a.png': { size: 10, mtime: 2 } }))
  assert.equal(h(), h({}), 'без fs: хеш прежний')
})

// ── исполнение ────────────────────────────────────────────────────────────────────────────────

async function fakeComfy() {
  const prompts: any[] = []
  const uploads: Array<{ name: string; bytes: number }> = []
  let input: Buffer | null = null // последний загруженный файл: из него честный результат (шаг 13в)
  let n = 0
  const server: Server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const body = Buffer.concat(chunks)
    const url = new URL(req.url!, 'http://x')
    const json = (v: unknown) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    if (url.pathname === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png'
      uploads.push({ name, bytes: body.length })
      input = uploadedBytes(body)
      return json({ name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      // Как настоящий ComfyUI 0.46: номер задачи — наш, если прислали (шаг 2, «без дублей»).
      const parsed = JSON.parse(body.toString())
      const id: string = parsed.prompt_id ?? `p${++n}`
      prompts.push({ id, prompt: parsed.prompt })
      return json({ prompt_id: id })
    }
    if (url.pathname.startsWith('/api/jobs/')) {
      const id = url.pathname.slice(10)
      if (prompts.some((p) => p.id === id)) return json({ id, status: 'completed' })
      res.writeHead(404, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: 'Job not found' }))
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice(9)
      const graph = prompts.find((p) => p.id === id)?.prompt
      if (!graph) return json({})
      const [saveId, save] = Object.entries<any>(graph).find(([, x]) => x.class_type === 'SaveImage')!
      const at = Date.now()
      return json({ [id]: { status: { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: at - 1000 }], ['execution_success', { timestamp: at }]] }, outputs: { [saveId]: { images: [{ filename: `${id}.png`, subfolder: save.inputs.filename_prefix, type: 'output' }] } } } })
    }
    if (url.pathname === '/view') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(upscaledPng(input)) } // честный ×4 последнего входа (шаг 13в)
    res.writeHead(404); res.end('{}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return { url, prompts, uploads, close: () => new Promise<void>((r) => server.close(() => r())) }
}

const upscale = () => catalog.items.get('upscale')!.pipeline
const runDeps = (comfyUrl: string) => ({ pool: db!.pool, config, catalog, comfy: new ComfyClient(comfyUrl, 10) })
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling')")

test('fs: файл читается с диска и уходит в ComfyUI, результат ложится в выбранный rw-корень', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfy()
  try {
    const res = await post('/runs', quoteBody({ items: ['fs:src/a.png'], save: { root: 'more', dir: 'готово' } }))
    assert.equal(res.statusCode, 201)
    assert.equal(res.json().itemNames['fs:src/a.png'], 'a.png')
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(runDeps(comfy.url), lease, () => true)
    const d = (await getRun(db.pool, lease.runId))!
    assert.equal(d.steps[0]!.status, 'succeeded')
    assert.equal(d.steps[0]!.result!.root, 'more')
    assert.match(d.steps[0]!.result!.url, /^\/api\/fs\/file\?root=more&path=/)
    assert.deepEqual(await readdir(join(base, 'more', 'готово')), ['a__upscale.png'])
    assert.ok(comfy.uploads[0]!.bytes > 100, 'файл ушёл в ComfyUI')
    assert.deepEqual(d.run.items, ['fs:src/a.png'])
    // zip берёт файлы из того корня, куда они легли
    const zip = await get(`/runs/${lease.runId}/zip`)
    assert.equal(zip.statusCode, 200)
  } finally {
    await comfy.close()
  }
})

test('fs: файл изменился после постановки — шаг падает с причиной, ComfyUI ничего не получает', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfy()
  try {
    await writeFile(join(base, 'src', 'меняется.png'), PNG)
    const res = await post('/runs', quoteBody({ items: ['fs:src/меняется.png'], save: { root: 'more', dir: 'c' } }))
    assert.equal(res.statusCode, 201)
    await writeFile(join(base, 'src', 'меняется.png'), Buffer.concat([PNG, Buffer.from('допись')]))
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await assert.rejects(executeRun(runDeps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    const step = (await getRun(db.pool, lease.runId))!.steps[0]!
    assert.equal(step.status, 'failed')
    assert.match(step.error!, /изменился с момента постановки/)
    assert.equal(comfy.uploads.length + comfy.prompts.length, 0)
  } finally {
    await comfy.close()
  }
})

test('save.onTaken = skip: занятое имя — шаг skipped с причиной, карта не трогается; свободное считается', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await clearLive()
  const comfy = await fakeComfy()
  try {
    await mkdir(join(base, 'more', 'пропуск'), { recursive: true })
    await writeFile(join(base, 'more', 'пропуск', 'a__upscale.png'), 'готовое')
    const res = await post('/runs', quoteBody({ items: ['fs:src/a.png', 'fs:src/b.jpg'], save: { root: 'more', dir: 'пропуск', onTaken: 'skip' } }))
    assert.equal(res.statusCode, 201)
    const lease = (await claim(db.pool, 'w', 30, { exclusive: true }))!
    await executeRun(runDeps(comfy.url), lease, () => true)
    const d = (await getRun(db.pool, lease.runId))!
    assert.deepEqual(d.steps.map((s) => s.status), ['skipped', 'succeeded'])
    assert.match(d.steps[0]!.error!, /уже занято.*onTaken = skip/)
    assert.equal(comfy.prompts.length, 1)
    assert.equal(d.run.doneSteps, 2, 'пропущенный шаг тоже «закончен»')
    assert.deepEqual((await readdir(join(base, 'more', 'пропуск'))).sort(), ['a__upscale.png', 'b__upscale.png'])
    assert.ok(d.events.some((e) => e.type === 'step.skipped'))
  } finally {
    await comfy.close()
  }
})
