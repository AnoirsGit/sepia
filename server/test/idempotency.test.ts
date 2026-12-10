// Шаг 9-0: ключ против повторной постановки (docs/steps/09-0-idempotency-key.md).
// Клиент поставил прогон, ответ потерялся, клиент повторил `POST /runs` с тем же `Idempotency-Key` — второго прогона
// и второго списания нет. Тесты из «Готово, когда»: два одинаковых запроса параллельно — один прогон; повтор после
// потерянного ответа — тот же id; тот же ключ с другим телом — отказ. Остальное — то, что легко сломать.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { createRunOnce, findByKey } from '../src/runs.ts'
import { repoPipelines, wholePng } from './helpers.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let app: ReturnType<typeof buildApp>
let catalog: Catalog
before(async () => {
  db = await testDb()
  if (!db) return
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-idem-'))
  await mkdir(join(dataDir, 'uploads'))
  for (const f of ['a.png', 'b.png']) await writeFile(join(dataDir, 'uploads', f), wholePng(8, 8))
  const config = loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', SEPIA_ROOTS: join(dataDir, 'нет-roots.json') })
  catalog = await loadPipelines(repoPipelines)
  app = buildApp({ config, catalog, pool: db.pool })
})
after(async () => { await db?.drop() })

const body = { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] }
const post = (payload: object, key?: string) =>
  app.inject({ method: 'POST', url: '/runs', payload, headers: key === undefined ? {} : { 'idempotency-key': key } })
/** Сколько прогонов и шагов в базе с этим ключом: ответ сервера можно подделать, строки — нет. */
const counted = async (key: string) => {
  const { rows } = await db!.pool.query<{ runs: number; steps: number }>(
    `SELECT count(DISTINCT r.id)::int AS runs, count(s.*)::int AS steps
       FROM runs r LEFT JOIN steps s ON s.run_id = r.id AND s.seq > 0 WHERE r.idempotency_key = $1`, [key])
  return rows[0]!
}

test('повтор после потерянного ответа: тот же id, 200 вместо 201, второго прогона нет', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const first = await post(body, key)
  assert.equal(first.statusCode, 201)
  const again = await post(body, key) // ответ на первый «потерялся» — клиент повторяет то же самое
  assert.equal(again.statusCode, 200)
  assert.equal(again.json().id, first.json().id)
  assert.deepEqual(await counted(key), { runs: 1, steps: 2 })
})

test('два одинаковых запроса параллельно — один прогон; оба получают его id', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const answers = await Promise.all(Array.from({ length: 8 }, () => post(body, key)))
  assert.deepEqual(answers.map((a) => a.statusCode).sort(), [200, 200, 200, 200, 200, 200, 200, 201])
  assert.equal(new Set(answers.map((a) => a.json().id)).size, 1)
  assert.deepEqual(await counted(key), { runs: 1, steps: 2 })
})

test('тот же ключ, другое тело — 422 idempotency_mismatch, прогон не создаётся и не меняется', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const first = (await post(body, key)).json()
  const other = await post({ ...body, items: ['a.png'] }, key)
  assert.equal(other.statusCode, 422)
  assert.equal(other.json().error, 'idempotency_mismatch')
  assert.deepEqual(await counted(key), { runs: 1, steps: 2 })
  assert.deepEqual((await app.inject({ url: `/runs/${first.id}` })).json().run.items, ['a.png', 'b.png'])
})

test('тело сверяется по смыслу: порядок ключей JSON не важен, порядок файлов — важен', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const first = (await post(body, key)).json()
  const reordered = await post({ items: ['a.png', 'b.png'], params: {}, pipelineId: 'upscale' }, key)
  assert.equal(reordered.statusCode, 200)
  assert.equal(reordered.json().id, first.id)
  assert.equal((await post({ ...body, items: ['b.png', 'a.png'] }, key)).statusCode, 422) // другой порядок — другие шаги
})

test('ключ — не отсев по содержимому: без ключа и с разными ключами одинаковые просьбы — разные прогоны', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const a = (await post(body)).json()
  const b = (await post(body)).json()
  assert.notEqual(a.id, b.id)
  const c = (await post(body, randomUUID())).json()
  const d = (await post(body, randomUUID())).json()
  assert.notEqual(c.id, d.id)
})

test('повтор отдаёт прогон как он есть сейчас: остановленный не встаёт в очередь заново', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const first = (await post(body, key)).json()
  assert.equal((await app.inject({ method: 'POST', url: `/runs/${first.id}/cancel` })).statusCode, 200)
  const again = await post(body, key)
  assert.equal(again.statusCode, 200)
  assert.equal(again.json().status, 'cancelled')
  const { rows } = await db.pool.query("SELECT count(*)::int AS n FROM events WHERE run_id = $1 AND type = 'run.queued'", [first.id])
  assert.equal(rows[0].n, 1) // повтор не пишет второго `run.queued`
})

test('повтор узнаётся раньше проверок: загрузку убрали — всё равно тот же прогон, а не 400', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  const gone = { ...body, items: ['a.png', 'нет-такой.png'] }
  assert.equal((await post(gone)).statusCode, 400) // без ключа такой запрос отклоняется проверкой файлов
  const first = (await post(body, key)).json()
  await db.pool.query("UPDATE runs SET input = jsonb_set(input, '{items}', '[\"a.png\", \"нет-такой.png\"]') WHERE id = $1", [first.id])
  // Ключ и отпечаток тела те же — сервер отвечает из базы, не перепроверяя файлы, которых, может быть, уже нет.
  const again = await post(body, key)
  assert.equal(again.statusCode, 200)
  assert.equal(again.json().id, first.id)
})

test('плохой ключ — 400 bad_params, прогон не создаётся', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const before = (await db.pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n
  for (const bad of ['', 'x'.repeat(256), 'ключ-по-русски', 'с пробелом']) {
    const res = await post(body, bad)
    assert.equal(res.statusCode, 400, `ключ «${bad.slice(0, 20)}»`)
    assert.equal(res.json().error, 'bad_params')
  }
  assert.equal((await db.pool.query('SELECT count(*)::int AS n FROM runs')).rows[0].n, before)
})

test('ошибка проверки ключ не занимает: после 400 тот же ключ с верным телом ставит прогон', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const key = randomUUID()
  assert.equal((await post({ ...body, items: ['нет-такой.png'] }, key)).statusCode, 400)
  assert.equal((await post(body, key)).statusCode, 201)
})

test('гонка, которую не видит проверка «нет ли уже»: второй INSERT с тем же ключом ничего не пишет и отдаёт null', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  // Оба запроса прошли findByKey, пока прогона ещё не было, и оба дошли до вставки. Решает уникальный индекс.
  const pipeline = catalog.items.get('upscale')!.pipeline
  const runKey = { key: randomUUID(), hash: 'отпечаток' }
  const [a, b] = await Promise.all([1, 2].map(() => createRunOnce(db!.pool, pipeline, body, 1000, undefined, undefined, runKey)))
  assert.equal([a, b].filter((r) => r === null).length, 1)
  assert.equal((await findByKey(db.pool, runKey.key))!.id, (a ?? b)!.id)
  assert.deepEqual(await counted(runKey.key), { runs: 1, steps: 2 })
})
