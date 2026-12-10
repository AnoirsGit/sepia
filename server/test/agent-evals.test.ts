// Шаг 13и: проверка самого экзамена (docs/steps/13i-agent-evals.md). Оценщик и прослойка поломок — тоже код, и он
// может врать: оценщик, который ставит «прошёл» любому миру, хуже, чем никакого. Здесь оценщику подсовывают
// заведомо честный и заведомо испорченные миры (строки базы руками, без кода sepia), а прослойке — запросы с
// известным исходом. Сам экзамен — `npm run evals:agent -w server`, долгий; эти тесты — быстрые, в `npm test`.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'
import { grade, type CheckId, type Execution, type GradeInput } from './evals/agent/grader.ts'
import { faultProxy } from './evals/agent/faults.ts'

let db: TestDb | null = null
before(async () => { db = await testDb() })
after(async () => { await db?.drop() })

const RUN = '11111111-1111-4111-8111-111111111111'

/**
 * Честный мир: прогон из одного шага апскейла, карта считала 2,5 с, списано 3, файл лежит, у провайдера одна задача.
 * `spoil` портит его так, как портят настоящие поломки, — поверх честного.
 */
async function world(spoil: (w: { sql: (q: string, p?: unknown[]) => Promise<unknown>; ledger: Execution[]; outputs: string; providerFiles: string[] }) => Promise<void> = async () => {}) {
  const pool = db!.pool
  await pool.query('TRUNCATE events, steps, runs CASCADE')
  const outputs = await mkdtemp(join(tmpdir(), 'sepia-grader-'))
  await mkdir(join(outputs, 'агент'))
  await writeFile(join(outputs, 'агент', 'cat__upscale.png'), 'x')
  await pool.query(`INSERT INTO runs (id, tenant_id, user_id, status, input, budget_credits, spent_credits, attempt) VALUES ($1, $1, $1, 'succeeded', '{}', 600, 3, 1)`, [RUN])
  await pool.query(`INSERT INTO steps (run_id, seq, kind, status, idempotency_key, provider_job_id, submissions, result) VALUES ($1, 1, 'generate', 'succeeded', $2, 'p1', 1, $3)`,
    [RUN, `${RUN}:1`, JSON.stringify({ path: 'агент/cat__upscale.png', gpuSeconds: 2.5 })])
  for (const [type, payload] of [
    ['run.queued', { steps: 1 }], ['run.claimed', { attempt: 1 }], ['run.planned', { files: 1 }],
    ['step.submitted', { seq: 1, promptId: 'p1' }], ['step.succeeded', { seq: 1, gpuSeconds: 2.5 }], ['run.succeeded', {}],
  ] as const) await pool.query('INSERT INTO events (run_id, type, payload) VALUES ($1, $2, $3)', [RUN, type, JSON.stringify(payload)])
  const w = {
    sql: (q: string, p: unknown[] = []) => pool.query(q, p),
    ledger: [{ promptId: 'p1', runId: RUN, seq: 1, state: 'done', seconds: 2.5 }] as Execution[],
    outputs,
    providerFiles: [`sepia/${RUN}/1_00001_.png`],
  }
  await spoil(w)
  const input: GradeInput = { pool, outputsDir: w.outputs, ledger: w.ledger, providerFiles: w.providerFiles, expect: { runs: 1, status: ['succeeded'], executions: 1, spent: [3] } }
  const checks = await grade(input)
  return { red: checks.filter((c) => !c.ok).map((c) => c.id).sort() as CheckId[], detail: checks.flatMap((c) => c.detail).join('\n') }
}

test('оценщик: честный мир — все шесть проверок зелёные', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { red, detail } = await world()
  assert.deepEqual(red, [], detail)
})

test('оценщик: опоздавший воркер списал шаг второй раз — красные «кредиты» и «порядок», и итог', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { red, detail } = await world(async (w) => {
    await w.sql('UPDATE runs SET spent_credits = 6')
    await w.sql(`INSERT INTO events (run_id, type, payload) VALUES ($1, 'step.succeeded', '{"seq":1,"gpuSeconds":2.5}')`, [RUN])
  })
  assert.deepEqual(red, ['credits', 'order', 'outcome'])
  assert.match(detail, /списано 6, а записано секунд карты 2\.5/)
  assert.match(detail, /шаг закончили дважды/)
})

test('оценщик: провайдер исполнил шаг дважды (дубль) — красное «одно исполнение»; снятая до начала задача исполнением не считается', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { red, detail } = await world(async (w) => {
    w.ledger.push({ promptId: 'p1', runId: RUN, seq: 1, state: 'done', seconds: 0 })
    w.ledger.push({ promptId: 'p9', runId: RUN, seq: 9, state: 'dropped', seconds: 0 }) // снятая до начала — не исполнение
  })
  assert.deepEqual(red, ['once', 'outcome'])
  assert.match(detail, /исполнений у провайдера 2/)
})

test('оценщик: провайдер считал, а база не записала (500 после приёма) — красные «кредиты» и «сироты» у провайдера', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { red, detail } = await world(async (w) => {
    await w.sql(`INSERT INTO steps (run_id, seq, kind, status, idempotency_key, failure, error) VALUES ($1, 2, 'generate', 'failed', $2, 'graph_rejected', 'граф не принят: 500')`, [RUN, `${RUN}:2`])
    await w.sql(`DELETE FROM events WHERE run_id = $1 AND type = 'run.succeeded'`, [RUN])
    await w.sql(`INSERT INTO events (run_id, type, payload) VALUES ($1, 'step.failed', '{"seq":2,"gpuSeconds":0,"failure":"graph_rejected"}'), ($1, 'run.failed', '{}')`, [RUN])
    await w.sql(`UPDATE runs SET status = 'failed'`)
    w.ledger.push({ promptId: 'p2', runId: RUN, seq: 2, state: 'done', seconds: 2.5 })
    w.providerFiles.push(`sepia/${RUN}/2_00001_.png`)
  })
  assert.deepEqual(red, ['credits', 'orphans', 'outcome'])
  assert.match(detail, /провайдер отработал 5\.00 с карты, а записано 2\.5/)
  assert.match(detail, /результат, который sepia не забрала/)
})

test('оценщик: лишний файл в результатах и прогон, который так и не закончился', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { red, detail } = await world(async (w) => {
    await writeFile(join(w.outputs, 'агент', 'cat__upscale-2.png'), 'x')
    await w.sql(`UPDATE runs SET status = 'running', lease_owner = 'w1'`)
    await w.sql(`DELETE FROM events WHERE run_id = $1 AND type = 'run.succeeded'`, [RUN])
  })
  assert.deepEqual(red, ['final', 'orphans', 'outcome'])
  assert.match(detail, /cat__upscale-2\.png — ни один готовый шаг на него не ссылается/)
  assert.match(detail, /аренду держит w1/)
})

/** Провайдер-образец для прослойки: считает принятые запросы и отвечает «ok». */
async function upstream() {
  const got: string[] = []
  const s = createServer((req, res) => {
    req.resume()
    req.on('end', () => { got.push(`${req.method} ${req.url}`); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}') })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(s.address() as { port: number }).port}`, got, close: () => new Promise<void>((r) => s.close(() => r())) }
}

test('прослойка: до приёма — провайдер запроса не видел; после приёма — видел, а ответ не дошёл; 500 и пропуск первых', async () => {
  const up = await upstream()
  const wire = await faultProxy(up.url, [
    { match: 'POST /prompt', do: 'drop-request', times: 1 },
    { match: 'POST /prompt', do: 'drop-response', times: 1 },
    { match: 'GET /history/', do: 'status', status: 500, after: 1, times: 2 },
  ])
  try {
    const post = () => fetch(`${wire.url}/prompt`, { method: 'POST', body: '{}' })
    await assert.rejects(post(), 'сброс до приёма — для зовущего обрыв')
    assert.deepEqual(up.got, [], 'провайдер запроса не видел')
    await assert.rejects(post(), 'ответ после приёма потерян — для зовущего тоже обрыв')
    assert.deepEqual(up.got, ['POST /prompt'], 'а провайдер задачу принял')
    assert.equal((await post()).status, 200, 'дальше — как есть')

    const codes = []
    for (let i = 0; i < 4; i++) codes.push((await fetch(`${wire.url}/history/p1`)).status)
    assert.deepEqual(codes, [200, 500, 500, 200], 'первый пропущен, два следующих — 500, дальше как есть')
    assert.deepEqual(wire.fired().map((f) => f.hit), [1, 1, 2], 'каждое правило сработало столько раз, сколько велено')
  } finally {
    await wire.close()
    await up.close()
  }
})

test('прослойка: задержка держит запрос на проводе — его видно в inflight', async () => {
  const up = await upstream()
  const wire = await faultProxy(up.url, [{ match: 'POST /upload/image', do: 'delay', ms: 300 }])
  try {
    const p = fetch(`${wire.url}/upload/image`, { method: 'POST', body: 'x' })
    while (wire.inflight('POST /upload/image') === 0) await new Promise((r) => setTimeout(r, 10))
    assert.deepEqual(up.got, [], 'пока держим — провайдер не видел')
    assert.equal((await p).status, 200)
    assert.equal(wire.inflight('POST /upload/image'), 0)
  } finally {
    await wire.close()
    await up.close()
  }
})
