// Шаг 8: наблюдаемость (docs/steps/08-observability.md). Трасса прогона на подставном ComfyUI и подставном экспортёре
// в памяти: дерево спанов с фазами шага, вид сбоя на упавшем шаге, «Стоп», «нет связи» и «ждёт согласия» — события, а
// не ошибки; метрики воркера и gate; без переменной окружения не включается ничего, с ней OTLP уходит в коллектор.
// Проверяется то, что увидит человек в Jaeger и в логе коллектора: имена, родители, атрибуты, статус.
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SpanKind, SpanStatusCode } from '@opentelemetry/api'
import { InMemorySpanExporter, type ReadableSpan } from '@opentelemetry/sdk-trace'
import { AggregationTemporality, InMemoryMetricExporter, type MetricData } from '@opentelemetry/sdk-metrics'
import { claim, finish, release } from '../src/lease.ts'
import { createRun, getRun } from '../src/runs.ts'
import { executeRun } from '../src/execute.ts'
import { loadPipelines, type Catalog } from '../src/pipelines.ts'
import { loadConfig } from '../src/config.ts'
import { buildApp } from '../src/app.ts'
import { ComfyClient, ComfyUnreachable } from '../src/providers/comfy.ts'
import { NeedsApproval } from '../src/lease.ts'
import { inSpan, startTelemetry, telemetryOn, tracer, type Telemetry } from '../src/telemetry.ts'
import { observeGate, recordStep, type GateSnapshot } from '../src/metrics.ts'
import { repoPipelines } from './helpers.ts'
import { fakeComfyRun, PNG } from './fake-comfy.ts'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
let catalog: Catalog
let dataDir: string
before(async () => {
  db = await testDb()
  catalog = await loadPipelines(repoPipelines)
  dataDir = await mkdtemp(join(tmpdir(), 'sepia-otel-'))
  await mkdir(join(dataDir, 'uploads'))
  await writeFile(join(dataDir, 'uploads', 'a.png'), PNG)
})
after(async () => { await db?.drop() })

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const config = (comfyUrl: string) => loadConfig({ DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: comfyUrl })
const deps = (comfyUrl: string, stop?: () => boolean) => ({ pool: db!.pool, catalog, comfy: new ComfyClient(comfyUrl, 10), config: config(comfyUrl), ...(stop ? { stop } : {}) })
const clearLive = () => db!.pool.query("UPDATE runs SET status = 'failed', lease_owner = NULL, lease_until = NULL WHERE status IN ('queued', 'running', 'cancelling', 'waiting_approval')")
const upscale = () => catalog.items.get('upscale')!.pipeline
const take = async () => (await claim(db!.pool, 'w', 30, { exclusive: true }))!
const queuedPayload = async (runId: string) => (await getRun(db!.pool, runId))!.events.find((e) => e.type === 'run.queued')!.payload

/** Включить телеметрию с экспортёрами в памяти. Спаны читаются после flush, до shutdown (он их стирает). */
async function inMemory() {
  const spans = new InMemorySpanExporter()
  const points = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE)
  const tel = (await startTelemetry('sepia-worker', { exporters: { spans, metrics: points } }))!
  const read = async () => {
    await tel.flush()
    const last = points.getMetrics().at(-1)
    return { spans: spans.getFinishedSpans(), metrics: last ? last.scopeMetrics.flatMap((s) => s.metrics) : [] }
  }
  return { tel, read }
}

const id = (s: ReadableSpan) => s.spanContext().spanId
const byStart = (a: ReadableSpan, b: ReadableSpan) => a.startTime[0] - b.startTime[0] || a.startTime[1] - b.startTime[1]
function one(spans: ReadableSpan[], name: string, where: (s: ReadableSpan) => boolean = () => true): ReadableSpan {
  const found = spans.filter((s) => s.name === name && where(s))
  assert.equal(found.length, 1, `спан «${name}» должен быть один, а их ${found.length}`)
  return found[0]!
}
const children = (spans: ReadableSpan[], parent: ReadableSpan) => spans.filter((s) => s.parentSpanContext?.spanId === id(parent)).sort(byStart)
const points = (ms: MetricData[], name: string) => ms.find((m) => m.descriptor.name === name)?.dataPoints ?? []

/** Подставной коллектор OTLP/HTTP: запоминает путь и тело каждого запроса. */
async function fakeCollector() {
  const got: Array<{ path: string; body: string }> = []
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    got.push({ path: req.url ?? '', body: Buffer.concat(chunks).toString() })
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end('{"partialSuccess":{}}')
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  return { url: `http://127.0.0.1:${(server.address() as { port: number }).port}`, got, close: () => new Promise<void>((r) => server.close(() => r())) }
}

test('без переменной окружения телеметрии нет: SDK не включается, спаны пустые, в событии создания нет traceparent, в коллектор ничего не ушло', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const collector = await fakeCollector()
  const comfy = await fakeComfyRun()
  try {
    assert.equal(await startTelemetry('sepia-worker', { env: {} }), null)
    assert.equal(await startTelemetry('sepia-worker', { env: { OTEL_EXPORTER_OTLP_ENDPOINT: '  ' } }), null, 'пустой адрес — то же, что нет')
    assert.equal(await startTelemetry('sepia-worker', { env: { OTEL_EXPORTER_OTLP_ENDPOINT: collector.url, OTEL_SDK_DISABLED: 'true' } }), null, 'стандартный выключатель сильнее адреса')
    assert.equal(telemetryOn(), false)
    assert.equal(tracer().startSpan('проба').isRecording(), false, 'без SDK спан ничего не пишет')

    await clearLive()
    const app = buildApp({ config: config(comfy.url), catalog, pool: db.pool })
    const run = (await app.inject({ method: 'POST', url: '/runs', payload: { pipelineId: 'upscale', params: {}, items: ['a.png'] } })).json()
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    await app.close()
    assert.deepEqual(await queuedPayload(run.id), { steps: 1 })
    assert.equal((await getRun(db.pool, run.id))!.steps[0]!.status, 'succeeded', 'прогон идёт как раньше')
    await sleep(300)
    assert.equal(collector.got.length, 0)
  } finally {
    await comfy.close()
    await collector.close()
  }
})

test('трасса прогона: POST /runs → создание (traceparent в run.queued) → корень захвата со ссылкой на создание → шаг и его фазы; метрики шага', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { tel, read } = await inMemory()
  const comfy = await fakeComfyRun()
  try {
    await clearLive()
    const app = buildApp({ config: config(comfy.url), catalog, pool: db.pool })
    // Зовущий (агент, скрипт) прислал свой traceparent — спан запроса продолжает его трассу.
    const caller = { trace: '5b8efff798038103d269b633813fc60c', span: 'eee19b7ec3c1b174' }
    const res = await app.inject({ method: 'POST', url: '/runs', headers: { traceparent: `00-${caller.trace}-${caller.span}-01` }, payload: { pipelineId: 'upscale', params: {}, items: ['a.png'] } })
    assert.equal(res.statusCode, 201)
    const run = res.json()
    const lease = await take()
    await executeRun(deps(comfy.url), lease, () => true)
    await finish(db.pool, lease, { status: 'succeeded' })
    await app.close()
    const { spans, metrics } = await read()

    // Сервер: спан запроса — продолжение трассы зовущего; в нём оценка и создание.
    const post = one(spans, 'POST /runs')
    assert.equal(post.kind, SpanKind.SERVER)
    assert.equal(post.spanContext().traceId, caller.trace)
    assert.equal(post.parentSpanContext?.spanId, caller.span)
    assert.deepEqual([post.attributes['http.request.method'], post.attributes['http.route'], post.attributes['http.response.status_code']], ['POST', '/runs', 201])
    assert.deepEqual(children(spans, post).map((s) => s.name), ['sepia.run.quote', 'sepia.run.create'])
    const create = one(spans, 'sepia.run.create')
    assert.equal(create.kind, SpanKind.PRODUCER)
    assert.deepEqual([create.attributes['sepia.run.id'], create.attributes['sepia.pipeline.id'], create.attributes['sepia.run.steps']], [run.id, 'upscale', 1])
    // Контекст создания лежит в событии run.queued — по нему воркер, который возьмёт прогон позже, ставит ссылку.
    assert.deepEqual(await queuedPayload(run.id), { steps: 1, traceparent: `00-${caller.trace}-${id(create)}-01` })

    // Воркер: своя трасса (прогон мог ждать часы и браться несколько раз), со ссылкой на создание.
    const root = one(spans, 'sepia.run')
    assert.equal(root.kind, SpanKind.CONSUMER)
    assert.equal(root.parentSpanContext, undefined, 'корень захвата — начало своей трассы')
    assert.notEqual(root.spanContext().traceId, caller.trace)
    assert.equal(root.links.length, 1)
    assert.deepEqual([root.links[0]!.context.traceId, root.links[0]!.context.spanId], [caller.trace, id(create)])
    assert.deepEqual(
      [root.attributes['sepia.run.id'], root.attributes['sepia.run.attempt'], root.attributes['sepia.pipeline.id'], root.attributes['sepia.run.steps'], root.attributes['sepia.run.outcome']],
      [run.id, 1, 'upscale', 1, 'done'])
    assert.equal(root.status.code, SpanStatusCode.UNSET)
    assert.equal(root.resource.attributes['service.name'], 'sepia-worker')
    assert.deepEqual(children(spans, root).map((s) => s.name), ['sepia.run.plan', 'sepia.run.approval', 'sepia.step'])

    // Шаг и его фазы — в порядке, как они идут в execute.ts.
    const step = one(spans, 'sepia.step')
    assert.deepEqual(children(spans, step).map((s) => s.name),
      ['sepia.step.reserve', 'sepia.step.input', 'sepia.step.submit', 'sepia.step.wait', 'sepia.step.collect', 'sepia.step.settle'])
    assert.deepEqual(
      [step.attributes['sepia.step.seq'], step.attributes['sepia.step.status'], step.attributes['sepia.step.gpu_seconds'], step.attributes['sepia.credits.charged']],
      [1, 'succeeded', 2.5, 3], 'секунды карты — по отметкам ComfyUI (2,5 с у подставного), списано вверх до целой')
    assert.equal(step.status.code, SpanStatusCode.UNSET)
    const submit = one(spans, 'sepia.step.submit')
    const promptId = (await db.pool.query<{ provider_job_id: string }>('SELECT provider_job_id FROM steps WHERE run_id = $1 AND seq = 1', [run.id])).rows[0]!.provider_job_id
    assert.equal(submit.kind, SpanKind.CLIENT)
    assert.deepEqual([submit.attributes['sepia.comfy.prompt_id'], submit.attributes['sepia.comfy.submission'], submit.attributes['server.address']], [promptId, 1, '127.0.0.1'])
    assert.equal(one(spans, 'sepia.step.input').attributes['sepia.input.via'], 'upload')
    assert.equal(one(spans, 'sepia.step.reserve').attributes['sepia.reserve.result'], 'ok')
    assert.ok(spans.filter((s) => s.name.startsWith('sepia.step') || s.name.startsWith('sepia.run.') && s.name !== 'sepia.run.create' && s.name !== 'sepia.run.quote').every((s) => s.spanContext().traceId === root.spanContext().traceId), 'все спаны воркера — в одной трассе')
    assert.ok(spans.every((s) => s.status.code !== SpanStatusCode.ERROR), 'ошибок нет')

    // Метрики: секунды карты на шаг по пайплайну, кредиты; сбоев нет. Номера прогона в метках нет.
    const gpu = points(metrics, 'sepia.step.gpu.duration')
    assert.equal(gpu.length, 1)
    assert.deepEqual(gpu[0]!.attributes, { 'sepia.pipeline.id': 'upscale', 'sepia.step.status': 'succeeded' })
    assert.deepEqual([(gpu[0]!.value as { count: number }).count, (gpu[0]!.value as { sum: number }).sum], [1, 2.5])
    assert.deepEqual(points(metrics, 'sepia.credits.spent').map((p) => [p.attributes, p.value]), [[{ 'sepia.pipeline.id': 'upscale' }, 3]])
    assert.deepEqual(points(metrics, 'sepia.step.failures'), [])
    assert.equal((await getRun(db.pool, run.id))!.run.spentCredits, 3, 'счётчик кредитов совпал с базой')
  } finally {
    await tel.shutdown()
    await comfy.close()
  }
})

test('упавший шаг: спан шага и фазы с ошибкой, error.type — вид сбоя из закрытого списка, секунды карты атрибутом; корень — step_failed; счётчик сбоев по виду', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { tel, read } = await inMemory()
  const comfy = await fakeComfyRun()
  comfy.flags.failNext = 1
  comfy.flags.gpuMs = 4200
  comfy.flags.failWith = { exception_type: 'torch.OutOfMemoryError', exception_message: 'Allocation on device 0 would exceed allowed memory. (out of memory)' }
  try {
    // Нехватка памяти посреди расчёта (регрессия 03.12): падает ожидание.
    await clearLive()
    await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    const lease = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease, { status: 'failed', error: 'упало шагов: 1 из 1' })
    // Файл больше предела загрузки (регрессия 02.12): падает загрузка входа, до ComfyUI граф не доходит.
    comfy.flags.uploadLimit = 10
    await clearLive()
    await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    const lease2 = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease2, () => true), /упало шагов: 1 из 1/)
    await finish(db.pool, lease2, { status: 'failed', error: 'упало шагов: 1 из 1' })
    const { spans, metrics } = await read()

    const [oomStep, bigStep] = spans.filter((s) => s.name === 'sepia.step').sort(byStart)
    assert.equal(oomStep!.status.code, SpanStatusCode.ERROR)
    assert.deepEqual(
      [oomStep!.attributes['error.type'], oomStep!.attributes['sepia.step.status'], oomStep!.attributes['sepia.step.gpu_seconds'], oomStep!.attributes['sepia.credits.charged']],
      ['out_of_memory', 'failed', 4.2, 5])
    const wait = one(spans, 'sepia.step.wait', (s) => s.parentSpanContext?.spanId === id(oomStep!))
    assert.deepEqual([wait.status.code, wait.attributes['error.type']], [SpanStatusCode.ERROR, 'out_of_memory'], 'видно, в какой фазе упало')
    assert.ok(!JSON.stringify(spans.map((s) => [s.attributes, s.status, s.events])).includes('Allocation'), 'текста ошибки ComfyUI в спанах нет — он в журнале')

    assert.deepEqual([bigStep!.status.code, bigStep!.attributes['error.type'], bigStep!.attributes['sepia.step.gpu_seconds']], [SpanStatusCode.ERROR, 'input_too_large', 0])
    const bigPhases = children(spans, bigStep!)
    assert.deepEqual(bigPhases.map((s) => s.name), ['sepia.step.reserve', 'sepia.step.input', 'sepia.step.settle'], 'до отправки графа не дошло')
    assert.equal(bigPhases[1]!.attributes['error.type'], 'input_too_large')

    for (const root of spans.filter((s) => s.name === 'sepia.run')) {
      assert.deepEqual([root.status.code, root.attributes['error.type'], root.attributes['sepia.run.outcome']], [SpanStatusCode.ERROR, 'step_failed', 'failed'])
    }
    assert.deepEqual(points(metrics, 'sepia.step.failures').map((p) => [p.attributes['error.type'], p.value]).sort(), [['input_too_large', 1], ['out_of_memory', 1]])
    assert.equal(points(metrics, 'sepia.credits.spent')[0]!.value, 5, 'отработанное до сбоя списано и посчитано')
    const failedGpu = points(metrics, 'sepia.step.gpu.duration').find((p) => p.attributes['sepia.step.status'] === 'failed')!
    assert.equal((failedGpu.value as { sum: number }).sum, 4.2)
  } finally {
    await tel.shutdown()
    await comfy.close()
  }
})

test('«Стоп», «ComfyUI не отвечает», «ждёт согласия» — события и исход прогона, а не ошибки', async (t) => {
  if (!db) return t.skip(SKIP_NO_DB)
  const { tel, read } = await inMemory()
  const comfy = await fakeComfyRun()
  try {
    // «Стоп», пока задача считается.
    comfy.flags.ms = 5000
    await clearLive()
    await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    let stopping = false
    const lease = await take()
    const going = executeRun(deps(comfy.url, () => stopping), lease, () => true)
    for (let i = 0; comfy.prompts.length === 0 && i < 500; i++) await sleep(10)
    stopping = true
    await assert.rejects(going, /остановлен по «Стоп»/)
    await release(db.pool, lease, 'тест').catch(() => {})

    // ComfyUI не отвечает: загрузка входа не прошла, прогон отпущен в очередь.
    await clearLive()
    await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'] }, 600)
    const lease2 = await take()
    await assert.rejects(executeRun(deps('http://127.0.0.1:9'), lease2, () => true), ComfyUnreachable)
    await release(db.pool, lease2, 'тест')

    // Бюджет меньше оценки шага: бронь не прошла, прогон ждёт согласия.
    await clearLive()
    await createRun(db.pool, upscale(), { pipelineId: 'upscale', params: {}, items: ['a.png'], budgetCredits: 1 }, 600)
    const lease3 = await take()
    await assert.rejects(executeRun(deps(comfy.url), lease3, () => true), NeedsApproval)
    const { spans } = await read()

    assert.ok(spans.every((s) => s.status.code !== SpanStatusCode.ERROR), `ошибок нет: ${spans.filter((s) => s.status.code === SpanStatusCode.ERROR).map((s) => s.name)}`)
    const [stopped, down, asked] = spans.filter((s) => s.name === 'sepia.run').sort(byStart)
    const events = (s: ReadableSpan) => s.events.map((e) => e.name)
    const inTrace = (root: ReadableSpan) => spans.filter((s) => s.spanContext().traceId === root.spanContext().traceId)

    assert.equal(stopped!.attributes['sepia.run.outcome'], 'cancelled')
    assert.deepEqual(events(stopped!), ['sepia.stop'])
    const stoppedStep = one(inTrace(stopped!), 'sepia.step')
    assert.equal(stoppedStep.attributes['sepia.step.status'], 'cancelled')
    assert.deepEqual(events(one(inTrace(stopped!), 'sepia.step.wait')), ['sepia.stop'])
    assert.equal(one(inTrace(stopped!), 'sepia.step.stop').attributes['sepia.stop.reason'], 'stop')

    assert.equal(down!.attributes['sepia.run.outcome'], 'waiting_comfy')
    assert.deepEqual(events(down!), ['sepia.comfy.unreachable'])
    assert.deepEqual(events(one(inTrace(down!), 'sepia.step.input')), ['sepia.comfy.unreachable'])
    assert.equal(inTrace(down!).filter((s) => s.name === 'sepia.step.settle').length, 0, 'шаг не записан: связи нет — не сбой')

    assert.equal(asked!.attributes['sepia.run.outcome'], 'waiting_approval')
    assert.deepEqual(events(asked!), ['sepia.run.waiting_approval'])
    assert.equal(one(inTrace(asked!), 'sepia.step.reserve').attributes['sepia.reserve.result'], 'over')
  } finally {
    await tel.shutdown()
    await comfy.close()
  }
})

test('метрики gate: память карты, очередь ComfyUI по состоянию и хозяину, состояние исполнителя; пока ComfyUI молчит — ни памяти, ни очереди', async () => {
  const points0 = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE)
  const tel = (await startTelemetry('sepia-gate', { exporters: { spans: new InMemorySpanExporter(), metrics: points0 } }))!
  let snap: GateSnapshot | null = null
  const stop = observeGate(() => snap)
  const read = async () => { await tel.flush(); return points0.getMetrics().at(-1)?.scopeMetrics.flatMap((s) => s.metrics) ?? [] }
  try {
    assert.deepEqual(await read(), [], 'до первого оборота gate писать нечего')
    const job = (status: 'running' | 'pending', source: 'sepia' | 'чужая') => ({ id: 'x', status, source, createdAt: null })
    snap = { state: 'external', up: true, vramUsedMb: 8192, vramTotalMb: 16311, queue: [job('running', 'чужая'), job('pending', 'sepia'), job('pending', 'чужая'), job('pending', 'чужая')] }
    let ms = await read()
    assert.deepEqual(points(ms, 'hw.gpu.memory.usage').map((p) => [p.attributes, p.value]), [[{ 'hw.id': 'gpu0' }, 8192 * 1024 * 1024]])
    assert.deepEqual(points(ms, 'hw.gpu.memory.limit').map((p) => p.value), [16311 * 1024 * 1024])
    const q = Object.fromEntries(points(ms, 'sepia.comfy.queue.size').map((p) => [`${p.attributes['sepia.job.state']}/${p.attributes['sepia.job.source']}`, p.value]))
    assert.deepEqual(q, { 'running/sepia': 0, 'running/foreign': 1, 'pending/sepia': 1, 'pending/foreign': 2 })
    const st = Object.fromEntries(points(ms, 'sepia.executor.status').map((p) => [p.attributes['sepia.executor.state'], p.value]))
    assert.deepEqual(st, { ready: 0, starting: 0, sleeping: 0, held: 0, external: 1, failed: 0 })

    snap = { state: 'sleeping', up: false, vramUsedMb: null, vramTotalMb: null, queue: [] }
    ms = await read()
    assert.equal(Object.fromEntries(points(ms, 'sepia.executor.status').map((p) => [p.attributes['sepia.executor.state'], p.value])).sleeping, 1)
    assert.deepEqual(points(ms, 'hw.gpu.memory.usage'), [], 'ComfyUI спит — память неизвестна, нуля не пишем')
    assert.deepEqual(points(ms, 'sepia.comfy.queue.size'), [])
  } finally {
    stop()
    await tel.shutdown()
  }
})

test('с OTEL_EXPORTER_OTLP_ENDPOINT спаны и метрики уходят в коллектор по OTLP/HTTP; после выключения SDK снят', async () => {
  const collector = await fakeCollector()
  const before = process.env.OTEL_EXPORTER_OTLP_ENDPOINT
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = collector.url // экспортёр читает стандартные переменные сам
  let tel: Telemetry | null = null
  try {
    tel = await startTelemetry('sepia-gate', { attributes: { 'sepia.executor': 'тест' } })
    assert.ok(tel)
    assert.equal(telemetryOn(), true)
    await inSpan('sepia.проба', { 'sepia.run.id': 'x' }, async () => { recordStep('upscale', 'succeeded', 1.2, null) })
    await tel.shutdown()
    tel = null
    const traces = collector.got.filter((g) => g.path === '/v1/traces')
    const ms = collector.got.filter((g) => g.path === '/v1/metrics')
    assert.equal(traces.length, 1)
    assert.match(traces[0]!.body, /"sepia\.проба"/)
    assert.match(traces[0]!.body, /"sepia-gate"/)
    assert.ok(ms.some((m) => m.body.includes('"sepia.credits.spent"')), 'метрики дошли при выключении')
    assert.equal(telemetryOn(), false)
    assert.equal(tracer().startSpan('после').isRecording(), false)
  } finally {
    await tel?.shutdown()
    if (before === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = before
    await collector.close()
  }
})
