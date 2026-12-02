// Лента главного экрана и имена файлов в прогонах — на настоящей базе.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 7, 0, 0, 0, 5, 8, 6, 0, 0, 0])
let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
before(async () => {
  db = await testDb()
  if (!db) return
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-gal-'))
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9' })
  app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: db.pool })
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
