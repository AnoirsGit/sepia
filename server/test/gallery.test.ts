// Лента главного экрана и имена файлов в прогонах — на настоящей базе.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines, wholePng } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const png = wholePng(7, 5)
let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
before(async () => {
  db = await testDb()
  if (!db) return
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-gal-'))
  // Апскейлеры для vary берутся с диска: своя папка models/ теста, а не ~/Desktop/ComfyUI владельца (на машине без
  // ComfyUI второй прогон получал 400 «файла нет среди моделей»). Как в testApp из helpers.ts.
  const modelsRoot = join(dataDir, 'models')
  await mkdir(join(modelsRoot, 'upscale_models'), { recursive: true })
  for (const f of ['4xLSDIR.pth', 'RealESRGAN_x4plus.pth']) await writeFile(join(modelsRoot, 'upscale_models', f), 'x')
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', MODELS_ROOT: modelsRoot })
  app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: db.pool })
  // Файлы, положенные в uploads мимо POST /uploads: без записи об исходном имени. С 05.12 прогон без файла не создаётся.
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['нет-записи.png', 'a.png', 'b.png']) await writeFile(join(dataDir, 'uploads', f), png)
})
after(async () => { await db?.drop() })

const upload = async (name: string) =>
  (await app.inject({ method: 'POST', url: `/uploads?name=${encodeURIComponent(name)}`, headers: { 'content-type': 'image/png' }, payload: png })).json()[0].name as string
const post = (items: string[], extra: object = {}) =>
  app.inject({ method: 'POST', url: '/runs', payload: { pipelineId: 'upscale', params: {}, items, ...extra } })

test('itemNames: исходное имя загрузки во всех ответах; нет записи — имя на диске', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const stored = await upload('кафе.png')
  const run = (await post([stored, 'нет-записи.png'])).json()
  assert.equal(run.itemNames[stored], 'кафе.png')
  assert.equal(run.itemNames['нет-записи.png'], 'нет-записи.png')
  assert.equal((await app.inject({ url: `/api/runs/${run.id}` })).json().run.itemNames[stored], 'кафе.png')
  assert.equal((await app.inject({ url: '/runs' })).json().find((r: { id: string }) => r.id === run.id).itemNames[stored], 'кафе.png')
  assert.equal((await app.inject({ url: '/runs/recent' })).json()[0].run.itemNames[stored], 'кафе.png')
})

test('/runs/recent: свежие сверху, с шагами, без событий, limit, не путается с /runs/:id', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const a = (await post(['a.png'])).json()
  const b = (await post(['a.png', 'b.png'], { vary: { param: 'model', values: ['4xLSDIR.pth', 'RealESRGAN_x4plus.pth'] } })).json()
  const res = await app.inject({ url: '/runs/recent?limit=2' })
  assert.equal(res.statusCode, 200)
  const list = res.json()
  assert.deepEqual(list.map((d: { run: { id: string } }) => d.run.id), [b.id, a.id])
  assert.equal(list[0].run.status, 'queued', 'очередь тоже в ленте')
  assert.equal(list[0].steps.length, 4)
  assert.equal(list[1].steps.length, 1)
  assert.deepEqual(list[0].events, [])
  assert.deepEqual(list[0].steps.map((s: { seq: number }) => s.seq), [1, 2, 3, 4])
  assert.equal(list[0].steps[1].variant, 'RealESRGAN_x4plus.pth')
  assert.equal((await app.inject({ url: '/api/runs/recent?limit=1' })).json().length, 1)
  assert.ok((await app.inject({ url: '/runs/recent' })).json().length >= 3) // по умолчанию до 20
  assert.equal((await app.inject({ url: '/runs/recent?limit=0' })).statusCode, 400)
  assert.equal((await app.inject({ url: '/runs/recent?limit=abc' })).statusCode, 400)
  assert.equal((await app.inject({ url: '/runs/recent?limit=1000' })).json().length >= 3, true) // потолок 100, не ошибка
  assert.equal((await app.inject({ url: '/runs/00000000-0000-0000-0000-000000000000' })).statusCode, 404)
})

// 05.12: прогон с пустым именем вставал в очередь и падал на шаге как input_changed («Файла нет»). Теперь отказ сразу:
// пустое имя — и в оценке, и в прогоне; имени нет среди загруженных — при создании прогона (оценка — цена «что если»).
test('прогон без загруженного файла не создаётся; пустое имя не принимает и оценка', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const was = (await app.inject({ url: '/runs' })).json().length
  const gone = await post(['a.png', 'нет-такого.png'])
  assert.equal(gone.statusCode, 400)
  assert.match(gone.json().message, /«нет-такого\.png» нет среди загруженных/)
  assert.equal((await post([''])).statusCode, 400)
  assert.match((await post([''])).json().message, /пустое имя/)
  const quote = await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'upscale', params: {}, items: [''] } })
  assert.equal(quote.statusCode, 400)
  assert.equal((await app.inject({ method: 'POST', url: '/quote', payload: { pipelineId: 'upscale', params: {}, items: ['нет-такого.png'] } })).statusCode, 200, 'оценка файла не требует')
  assert.equal((await post(['../a.png'])).statusCode, 400, 'выход из uploads — тоже «нет среди загруженных»')
  assert.equal((await app.inject({ url: '/runs' })).json().length, was, 'ни одного лишнего прогона')
  assert.equal((await post(['a.png'])).statusCode, 201, 'загруженный файл проходит')
})
