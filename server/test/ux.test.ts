// Отметки «лучший», «убрать» и zip — на настоящей базе.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { unzipSync, strFromU8 } from 'fflate'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { migrate } from '../src/db.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
let outRoot: string
before(async () => {
  db = await testDb()
  if (!db) return
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-ux-'))
  outRoot = join(dataDir, 'outputs')
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9' })
  app = buildApp({ config, catalog: await loadPipelines(repoPipelines), pool: db.pool })
  // Прогон создаётся только из загруженных файлов (05.12): кладём их в uploads заранее.
  await mkdir(join(dataDir, 'uploads'))
  for (let i = 0; i < 4; i++) await writeFile(join(dataDir, 'uploads', `f${i}.png`), 'x')
})
after(async () => { await db?.drop() })

const post = (url: string, payload?: object) => app.inject({ method: 'POST', url, payload })
async function newRun(n: number) {
  return (await post('/runs', { pipelineId: 'upscale', params: {}, items: Array.from({ length: n }, (_, i) => `f${i}.png`) })).json()
}
/** Сделать шаг «готовым» с файлом на диске (или без файла). */
async function finishStep(runId: string, seq: number, path: string, content: string | null) {
  if (content !== null) {
    await mkdir(join(outRoot, ...path.split('/').slice(0, -1)), { recursive: true })
    await writeFile(join(outRoot, ...path.split('/')), content)
  }
  const result = { url: '/x', path, gpuSeconds: 1, kind: 'image', width: 1, height: 1, seconds: null, bytes: 1 }
  await db!.pool.query("UPDATE steps SET status = 'succeeded', result = $3 WHERE run_id = $1 AND seq = $2", [runId, seq, result])
}

test('миграция: догоняет старую базу без колонок и повторяется без ошибок', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  await db.pool.query('ALTER TABLE steps DROP COLUMN starred; ALTER TABLE runs DROP COLUMN hidden')
  assert.equal(await migrate(db.pool), false, 'базовая схема уже была')
  await migrate(db.pool) // второй раз — тоже без ошибок
  const { rows } = await db.pool.query("SELECT column_name FROM information_schema.columns WHERE column_name IN ('starred', 'hidden')")
  assert.equal(rows.length, 2)
})

test('star: отметка видна во всех ответах, снимается, 404 и 400', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun(2)
  assert.equal((await post(`/runs/${run.id}/steps/2/star`, { starred: true })).statusCode, 204)
  const steps = (await app.inject({ url: `/api/runs/${run.id}` })).json().steps
  assert.deepEqual(steps.map((s: { starred: boolean }) => s.starred), [false, true])
  const recent = (await app.inject({ url: '/runs/recent' })).json().find((d: { run: { id: string } }) => d.run.id === run.id)
  assert.equal(recent.steps[1].starred, true)
  assert.equal((await post(`/api/runs/${run.id}/steps/2/star`, { starred: false })).statusCode, 204)
  assert.equal((await app.inject({ url: `/runs/${run.id}` })).json().steps[1].starred, false)
  assert.equal((await post(`/runs/${run.id}/steps/9/star`, { starred: true })).statusCode, 404)
  assert.equal((await post(`/runs/${run.id}/steps/x/star`, { starred: true })).statusCode, 404)
  assert.equal((await post('/runs/00000000-0000-0000-0000-000000000000/steps/1/star', { starred: true })).statusCode, 404)
  assert.equal((await post('/runs/нет/steps/1/star', { starred: true })).statusCode, 404)
  assert.equal((await post(`/runs/${run.id}/steps/1/star`, { starred: 'да' })).statusCode, 400)
})

test('hide: пропадает из /runs, /runs/recent и /results, а /runs/:id отдаётся', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun(1)
  await finishStep(run.id, 1, 'h/f0.png', 'x')
  const has = async (url: string, pick: (j: any) => string[]) => pick((await app.inject({ url })).json()).includes(run.id)
  assert.equal(await has('/runs', (j) => j.map((r: any) => r.id)), true)
  assert.equal(await has('/results?item=f0.png', (j) => j.map((x: any) => x.run.id)), true)
  assert.equal((await post(`/runs/${run.id}/hide`)).statusCode, 204)
  assert.equal(await has('/api/runs', (j) => j.map((r: any) => r.id)), false)
  assert.equal(await has('/runs/recent', (j) => j.map((d: any) => d.run.id)), false)
  assert.equal(await has('/results?item=f0.png', (j) => j.map((x: any) => x.run.id)), false)
  assert.equal((await app.inject({ url: `/runs/${run.id}` })).statusCode, 200)
  assert.equal((await post('/runs/00000000-0000-0000-0000-000000000000/hide')).statusCode, 404)
})

test('zip: все готовые, только отмеченные, повтор имён, пропавший файл — в _пропущено.txt', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun(4)
  await finishStep(run.id, 1, 'а/кот.png', 'one')
  await finishStep(run.id, 2, 'б/кот.png', 'two') // то же имя в другой папке
  await finishStep(run.id, 3, 'а/нет.png', null) // файла на диске нет
  await post(`/runs/${run.id}/steps/2/star`, { starred: true })
  const all = await app.inject({ url: `/api/runs/${run.id}/zip` })
  assert.equal(all.statusCode, 200)
  assert.equal(all.headers['content-type'], 'application/zip')
  assert.equal(all.headers['content-disposition'], `attachment; filename="upscale-${run.id.slice(0, 8)}.zip"`)
  const files = unzipSync(new Uint8Array(all.rawPayload))
  assert.deepEqual(Object.keys(files).sort(), ['_пропущено.txt', 'кот-2.png', 'кот.png'])
  assert.equal(strFromU8(files['кот.png']!), 'one')
  assert.equal(strFromU8(files['кот-2.png']!), 'two')
  assert.match(strFromU8(files['_пропущено.txt']!), /а\/нет\.png/)

  const only = unzipSync(new Uint8Array((await app.inject({ url: `/runs/${run.id}/zip?starred=1` })).rawPayload))
  assert.deepEqual(Object.keys(only), ['кот.png'])
  assert.equal(strFromU8(only['кот.png']!), 'two')
})

test('zip: нечего упаковать — 404 с понятным сообщением', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const run = await newRun(1)
  const res = await app.inject({ url: `/runs/${run.id}/zip` })
  assert.equal(res.statusCode, 404)
  assert.match(res.json().message, /нет готовых результатов/)
  await finishStep(run.id, 1, 'z/a.png', 'a')
  const none = await app.inject({ url: `/runs/${run.id}/zip?starred=1` })
  assert.equal(none.statusCode, 404)
  assert.match(none.json().message, /Нет отмеченных/)
  assert.equal((await app.inject({ url: '/runs/00000000-0000-0000-0000-000000000000/zip' })).statusCode, 404)
})
