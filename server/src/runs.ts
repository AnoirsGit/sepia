// Прогоны в базе: создать (вместе со всеми шагами), прочитать список и один прогон.
// Здесь нет ничего про аренду — это lease.ts. Здесь только «что лежит в таблицах и как это показать».
import type pg from 'pg'
import { SpanKind, type Span } from '@opentelemetry/api'
import { EVENTS_CHANNEL } from './eventstream.ts'
import { inSpan, traceCarrier } from './telemetry.ts'
import type { FsMeta } from './fsitems.ts'
import type { CommandSpec, NodeEdits, LoraUse, NewRun, Pipeline, Run, RunDetail, RunEvent, Step, StepExit, StepKind, StepStatus, RunStatus, SaveOptions, Vary } from '../../shared/types.ts'

/** Учётных записей нет (docs/contract.md): все прогоны — владельца. Колонки tenant/user есть в схеме курса. */
export const OWNER = '00000000-0000-0000-0000-000000000001'

/** Что лежит в runs.input. Шаги считаются отсюда же, поэтому храним всё, из чего они получились. */
export interface RunInput {
  pipeline: string
  params: Record<string, string | number>
  items: Array<string | number>
  vary: Vary | null
  save: SaveOptions | null
  loras?: LoraUse[] // у старых прогонов поля нет
  nodes?: NodeEdits // и этого тоже
  command?: CommandSpec // команда клиента (шаг 9д): только из POST /commands, поле запроса POST /runs сюда не попадает
  fsMeta?: FsMeta // размер и время правки входов `fs:` на момент постановки; у старых прогонов нет
}

/**
 * Сколько шагов и какой файл и вариант у шага `seq`.
 * Шаги идут «файл за файлом, внутри — все варианты»: seq = i × V + v + 1 (docs/architecture.md, «База»).
 * Без файлов шаг один; без сравнения вариант один.
 */
export function stepCount(input: RunInput): number {
  return Math.max(1, input.items.length) * (input.vary?.values.length ?? 1)
}
export function itemOf(input: RunInput, seq: number): { item: string | number | null; variant: string | number | null } {
  const V = input.vary?.values.length ?? 1
  const i = Math.floor((seq - 1) / V)
  const v = (seq - 1) % V
  return { item: input.items[i] ?? null, variant: input.vary ? input.vary.values[v]! : null }
}

/**
 * Пишет событие прогона. Одна команда делает две вещи по порядку: берёт замок строки прогона и только потом
 * вставляет событие — номер (`id`) выдаётся при вставке, то есть уже под замком.
 *
 * Зачем замок (урок 04, п. 8). Номер выдаётся при вставке, а видно событие после коммита. Без замка два писателя
 * могут закоммититься в обратном порядке: читатель увидит № 268, уйдёт курсором дальше, а № 267 появится позже —
 * и пропадёт для него навсегда. С замком второй писатель ждёт коммита первого и получает номер больше: у одного
 * прогона номера идут в порядке коммитов. Между разными прогонами порядок не нужен — поток читает один прогон.
 *
 * `pg_notify` — звонок потокам (`eventstream.ts`): внутри транзакции он уходит при коммите, не раньше.
 */
export async function addEvent(c: pg.PoolClient | pg.Pool, runId: string, type: RunEvent['type'], payload: Record<string, unknown> = {}) {
  await c.query(
    `WITH run AS (SELECT id FROM runs WHERE id = $1 FOR UPDATE)
     INSERT INTO events (run_id, type, payload) SELECT id, $2::text, $3::jsonb FROM run`,
    [runId, type, JSON.stringify(payload)],
  )
  await c.query('SELECT pg_notify($1, $2)', [EVENTS_CHANNEL, runId])
}

/** Позвонить потокам сразу нескольких прогонов (после массовой записи событий). */
async function ring(pool: pg.Pool, runIds: string[]) {
  if (runIds.length) await pool.query('SELECT pg_notify($1, x) FROM unnest($2::text[]) AS x', [EVENTS_CHANNEL, runIds])
}

/**
 * Прогон и все его шаги — одной транзакцией. Если упадём посередине, не останется прогона без шагов:
 * воркер взял бы его и не знал, что делать.
 *
 * `quote` — оценка этого запуска (шаг 5). Оценка выше лимита — прогон создаётся в `waiting_approval`: воркер такие
 * не берёт, а вопрос человеку («столько-то секунд карты на такой-то запуск?») лежит событием рядом.
 *
 * Шаг 8: создание — спан `sepia.run.create` (PRODUCER: прогон — сообщение в очередь). Его контекст (`traceparent`)
 * пишется в событие `run.queued`: воркер возьмёт прогон позже, в другом процессе, и поставит на него ссылку. Это
 * «контекст в заголовках сообщения» из урока 07 — только сообщение здесь строка таблицы. Без телеметрии поля нет.
 */
export async function createRun(pool: pg.Pool, pipeline: Pipeline, req: NewRun, defaultBudget: number, fsMeta?: FsMeta, quote?: { credits: number; paramsHash: string }): Promise<Run> {
  return (await createRunOnce(pool, pipeline, req, defaultBudget, fsMeta, quote))!
}

/** Ключ постановки (шаг 9-0): что прислал клиент в `Idempotency-Key` и отпечаток тела запроса. */
export interface RunKey { key: string; hash: string }

/**
 * То же, что `createRun`, но с ключом постановки. `null` — прогон с этим ключом уже есть: его вставил параллельный
 * запрос, пока этот шёл через проверки. Ничего не записано; кто это и с тем ли телом — пусть смотрит `findByKey`.
 */
export function createRunOnce(pool: pg.Pool, pipeline: Pipeline, req: NewRun, defaultBudget: number, fsMeta?: FsMeta, quote?: { credits: number; paramsHash: string }, runKey?: RunKey, command?: CommandSpec): Promise<Run | null> {
  return inSpan('sepia.run.create', { 'sepia.pipeline.id': pipeline.id }, (span) => insertRun(span, pool, pipeline, req, defaultBudget, fsMeta, quote, runKey, command), { kind: SpanKind.PRODUCER })
}

/** Прогон, поставленный с этим ключом, и отпечаток тела, с которым его ставили. Ключи — внутри арендатора. */
export async function findByKey(pool: pg.Pool, key: string): Promise<{ id: string; hash: string } | null> {
  const { rows } = await pool.query<{ id: string; request_hash: string }>(
    'SELECT id, request_hash FROM runs WHERE tenant_id = $1 AND idempotency_key = $2', [OWNER, key])
  return rows[0] ? { id: rows[0].id, hash: rows[0].request_hash } : null
}

async function insertRun(span: Span, pool: pg.Pool, pipeline: Pipeline, req: NewRun, defaultBudget: number, fsMeta?: FsMeta, quote?: { credits: number; paramsHash: string }, runKey?: RunKey, command?: CommandSpec): Promise<Run | null> {
  const input: RunInput = {
    pipeline: pipeline.id,
    params: req.params ?? {},
    items: req.items ?? [],
    vary: req.vary ?? null,
    save: req.save ?? null,
    loras: req.loras ?? [],
    nodes: req.nodes ?? {},
    ...(fsMeta && Object.keys(fsMeta).length ? { fsMeta } : {}),
    ...(command ? { command } : {}),
  }
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const budget = req.budgetCredits ?? defaultBudget
    const over = quote !== undefined && quote.credits > budget
    // Шаг 9-0: ключ занят — строка не вставляется, `rows` пуст. Если параллельный запрос с тем же ключом ещё не
    // закоммитился, база ждёт его исхода на уникальном индексе: закоммитил — здесь «занято», откатил — вставляем мы.
    const { rows } = await c.query(
      `INSERT INTO runs (tenant_id, user_id, input, budget_credits, status, idempotency_key, request_hash) VALUES ($1, $1, $2, $3, $4, $5, $6)
       ON CONFLICT (tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`,
      [OWNER, input, budget, over ? 'waiting_approval' : 'queued', runKey?.key ?? null, runKey?.hash ?? null],
    )
    if (!rows[0]) {
      await c.query('ROLLBACK')
      span.setAttribute('sepia.run.replayed', true)
      return null
    }
    const runId: string = rows[0].id
    const n = stepCount(input)
    for (let seq = 1; seq <= n; seq++) {
      // Ключ шага пишется сейчас, до любого вызова провайдера: он один и тот же при любом повторе (урок 02).
      await c.query('INSERT INTO steps (run_id, seq, kind, idempotency_key) VALUES ($1, $2, $3, $4)', [runId, seq, 'generate' satisfies StepKind, `${runId}:${seq}`])
    }
    await addEvent(c, runId, 'run.queued', { steps: n, ...traceCarrier() })
    if (over) await addEvent(c, runId, 'run.waiting_approval', { credits: quote.credits, paramsHash: quote.paramsHash, budget, spent: 0, reason: 'оценка выше лимита' })
    span.setAttributes({ 'sepia.run.id': runId, 'sepia.run.steps': n, 'sepia.run.status': over ? 'waiting_approval' : 'queued' })
    await c.query('COMMIT')
    return (await getRun(pool, runId))!.run
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

// Одна выборка на список и на один прогон: место в очереди и число готовых шагов считает база.
// `seq > 0`: шаг 0 — запись плана в журнале (шаг 3), не работа карты; в счётчики и списки шагов он не входит.
const RUN_SELECT = `
  SELECT r.*,
    (SELECT count(*) FROM steps s WHERE s.run_id = r.id AND s.seq > 0)::int AS steps_total,
    (SELECT count(*) FROM steps s WHERE s.run_id = r.id AND s.seq > 0 AND s.status IN ('succeeded', 'failed', 'cancelled', 'skipped'))::int AS steps_done,
    (SELECT count(*) FROM events e WHERE e.run_id = r.id AND e.type = 'run.reclaimed')::int AS reclaims,
    (SELECT COALESCE(sum((e.payload->>'pauseSeconds')::float8), 0) FROM events e WHERE e.run_id = r.id AND e.type = 'step.cooled')::float8 AS pause_seconds,
    CASE WHEN r.status = 'queued' THEN
      (SELECT count(*) FROM runs q WHERE q.status = 'queued' AND (q.created_at, q.id) <= (r.created_at, r.id))::int
    END AS position,
    CASE WHEN r.status = 'queued' THEN
      (SELECT e.type || '|' || COALESCE(e.payload->>'since', '') || '|' || COALESCE(e.payload->>'reason', '') FROM events e WHERE e.run_id = r.id ORDER BY e.id DESC LIMIT 1)
    END AS last_event
  FROM runs r`

interface RunRow {
  id: string; status: RunStatus; input: RunInput; budget_credits: number; spent_credits: number; pause_seconds: number; attempt: number; reclaims: number
  cancel_requested: boolean; error: string | null; created_at: Date; updated_at: Date
  steps_total: number; steps_done: number; position: number | null; last_event: string | null
}

/** Одна фраза «почему ждёт»: из последнего события, без отдельной таблицы. */
export function reasonOf(r: Pick<RunRow, 'status' | 'position' | 'last_event'>): string | null {
  if (r.status !== 'queued') return null
  const [type, since, ...rest] = (r.last_event ?? '').split('|')
  if (type === 'run.waiting_comfy') {
    // Причину от gate («пауза до 03:00», «жду ComfyUI: запускается…») показываем как есть; прежняя «не отвечает» — со временем.
    const why = rest.join('|')
    if (why && why !== 'не отвечает' && !why.startsWith('ComfyUI не отвечает')) return why
    const at = since ? new Date(since) : null
    const clock = at && !Number.isNaN(at.getTime()) ? at.toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' }) : null
    return clock ? `жду ComfyUI: не отвечает с ${clock}` : 'жду ComfyUI: не отвечает'
  }
  if (type === 'run.waiting_memory') return rest.join('|') || 'жду память карты' // фраза воркера: сколько нужно и сколько свободно
  return (r.position ?? 1) > 1 ? `жду очереди: впереди ${r.position! - 1}` : 'следующий в очереди'
}

/** Команда для показа: значения переменных наружу не идут — очередь видна и из тейлнета. */
function shownCommand({ profile, label, argv, cwd, env, timeoutSeconds, vramGb }: CommandSpec): Run['command'] {
  return { profile, label, argv, cwd, env: Object.keys(env), timeoutSeconds, vramGb }
}

function toRun(r: RunRow): Run {
  return {
    id: r.id,
    pipelineId: r.input.pipeline,
    status: r.status,
    params: r.input.params,
    items: r.input.items,
    vary: r.input.vary,
    save: r.input.save,
    ...(r.input.command ? { command: shownCommand(r.input.command) } : {}),
    loras: r.input.loras ?? [],
    nodes: r.input.nodes ?? {},
    itemNames: {}, // имена заполняет слой API: диск и базу тут не мешаем (app.ts, withNames)
    steps: r.steps_total,
    doneSteps: r.steps_done,
    budgetCredits: r.budget_credits,
    spentCredits: r.spent_credits,
    pauseSeconds: Math.round(r.pause_seconds * 10) / 10,
    attempt: r.attempt,
    reclaims: r.reclaims,
    cancelRequested: r.cancel_requested,
    error: r.error,
    position: r.position,
    reason: reasonOf(r),
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }
}

/**
 * Все готовые результаты одного исходного файла — из любых прогонов и пайплайнов (сравнение «по файлу»).
 * Файл шага считается из номера (itemOf), поэтому сначала находим прогоны, где этот файл есть, потом шаги.
 */
export async function resultsFor(pool: pg.Pool, item: string): Promise<Array<{ run: Run; step: Step }>> {
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM runs WHERE input->'items' ? $1 AND NOT hidden ORDER BY created_at DESC LIMIT 50", [item])
  const out: Array<{ run: Run; step: Step }> = []
  for (const { id } of rows) {
    const d = await getRun(pool, id)
    for (const step of d?.steps ?? []) if (step.item === item && step.status === 'succeeded' && step.result) out.push({ run: d!.run, step })
  }
  return out
}

/** Свежие сверху; сто последних — на экране очереди больше не нужно. */
export async function listRuns(pool: pg.Pool): Promise<Run[]> {
  const { rows } = await pool.query<RunRow>(`${RUN_SELECT} WHERE NOT r.hidden ORDER BY r.created_at DESC LIMIT 100`)
  return rows.map(toRun)
}

interface StepRow {
  run_id: string; seq: number; kind: StepKind; status: StepStatus; idempotency_key: string
  provider_job_id: string | null; result: Step['result']; error: string | null; failure: Step['failure']; starred: boolean; updated_at: Date
}

function toStep(runId: string, input: RunInput, s: StepRow): Step {
  // У команды клиента в result лежит только итог программы (`exit`): файла-результата sepia о ней не знает.
  const own = input.command ? { result: null, exit: (s.result as { exit?: StepExit } | null)?.exit ?? null } : { result: s.result }
  return {
    runId, seq: s.seq, kind: s.kind, status: s.status, idempotencyKey: s.idempotency_key,
    providerJobId: s.provider_job_id, ...itemOf(input, s.seq), ...own, error: s.error, failure: s.failure, starred: s.starred, updatedAt: s.updated_at.toISOString(),
  }
}

/**
 * Лента главного экрана: последние прогоны (идущие и в очереди тоже) с шагами, без событий.
 * Два запроса на всё: прогоны, потом шаги всех этих прогонов разом — без запроса на каждый прогон.
 */
export async function recentRuns(pool: pg.Pool, limit: number): Promise<RunDetail[]> {
  const { rows } = await pool.query<RunRow>(`${RUN_SELECT} WHERE NOT r.hidden ORDER BY r.created_at DESC, r.id DESC LIMIT $1`, [limit])
  if (rows.length === 0) return []
  const steps = await pool.query<StepRow>('SELECT * FROM steps WHERE run_id = ANY($1::uuid[]) AND seq > 0 ORDER BY run_id, seq', [rows.map((r) => r.id)])
  return rows.map((r) => ({
    run: toRun(r),
    steps: steps.rows.filter((s) => s.run_id === r.id).map((s) => toStep(r.id, r.input, s)),
    events: [],
  }))
}

export async function getRun(pool: pg.Pool, id: string): Promise<RunDetail | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null // не UUID — такого прогона точно нет, а базе кривой id не нравится
  const { rows } = await pool.query<RunRow>(`${RUN_SELECT} WHERE r.id = $1`, [id])
  if (!rows[0]) return null
  const run = toRun(rows[0])
  const input = rows[0].input
  const steps = await pool.query<StepRow>('SELECT * FROM steps WHERE run_id = $1 AND seq > 0 ORDER BY seq', [id])
  const events = await pool.query<{ id: string; type: RunEvent['type']; payload: Record<string, unknown>; created_at: Date }>(
    'SELECT * FROM events WHERE run_id = $1 ORDER BY id', [id])
  return {
    run,
    steps: steps.rows.map((s) => toStep(id, input, s)),
    events: events.rows.map((e) => ({ id: Number(e.id), runId: id, type: e.type, payload: e.payload, createdAt: e.created_at.toISOString() })),
  }
}

const isUuid = (id: string) => /^[0-9a-f-]{36}$/.test(id)

/** Отметить результат шага лучшим или снять. false — нет такого шага. */
export async function starStep(pool: pg.Pool, runId: string, seq: number, starred: boolean): Promise<boolean> {
  if (!isUuid(runId)) return false
  const r = await pool.query('UPDATE steps SET starred = $3 WHERE run_id = $1 AND seq = $2', [runId, seq, starred])
  return r.rowCount === 1
}

/** Убрать прогон из ленты и списков. Файлы остаются, `getRun` его по-прежнему отдаёт. false — нет такого прогона. */
export async function hideRun(pool: pg.Pool, runId: string): Promise<boolean> {
  if (!isUuid(runId)) return false
  const r = await pool.query('UPDATE runs SET hidden = true WHERE id = $1', [runId])
  return r.rowCount === 1
}

/** Лежит ли по этому пути результат какого-нибудь шага (у корня `outputs` поле `root` в результате не пишется). */
export async function isResult(pool: pg.Pool, root: string, path: string): Promise<boolean> {
  const { rows } = await pool.query("SELECT 1 FROM steps WHERE result->>'path' = $1 AND COALESCE(result->>'root', 'outputs') = $2 LIMIT 1", [path, root])
  return rows.length > 0
}

/** Почему прогон ждёт: ComfyUI не готов или пауза (`run.waiting_comfy`) — или память карты (`run.waiting_memory`, шаг 9в). */
export type WaitingEvent = 'run.waiting_comfy' | 'run.waiting_memory'

/**
 * Воркер прогоны не берёт (ComfyUI не готов, пауза, нет памяти карты): всем, кто стоит в очереди, ставится причина
 * (событие `event`). Тем, у кого она уже последняя, — не повторяется. Одна запись на прогон за простой, не одна на каждый тик.
 */
export async function markWaiting(pool: pg.Pool, since: Date, reason = 'не отвечает', event: WaitingEvent = 'run.waiting_comfy'): Promise<number> {
  // Строки прогонов берутся под замок, как в addEvent: эти события пишет воркер или gate, а сервер в тот же миг может
  // писать «Стоп» тому же прогону. ORDER BY — чтобы два таких запроса брали замки в одном порядке и не зашли в тупик.
  const r = await pool.query<{ run_id: string }>(
    `WITH q AS (
       SELECT q.id FROM runs q WHERE q.status = 'queued'
         AND (COALESCE((SELECT e.type FROM events e WHERE e.run_id = q.id ORDER BY e.id DESC LIMIT 1), '') <> $3::text
           -- причина сменилась (пауза → запуск): новая строка. Прежнее «не отвечает» не повторяется — одна запись на простой.
           OR ($2::text <> 'не отвечает' AND COALESCE((SELECT e.payload->>'reason' FROM events e WHERE e.run_id = q.id ORDER BY e.id DESC LIMIT 1), '') <> $2::text))
       ORDER BY q.id FOR UPDATE)
     INSERT INTO events (run_id, type, payload)
     SELECT q.id, $3::text, jsonb_build_object('since', $1::text, 'reason', $2::text) FROM q
     RETURNING run_id`,
    [since.toISOString(), reason, event],
  )
  await ring(pool, r.rows.map((x) => x.run_id))
  return r.rowCount ?? 0
}

/**
 * Ждать больше нечего: у тех, кто ждал, причина снимается — последнее событие перестаёт быть ожиданием. Каждому — своим
 * словом: ждал ComfyUI — `run.comfy_back`, ждал память карты — `run.memory_back`.
 */
export async function markBack(pool: pg.Pool): Promise<number> {
  const r = await pool.query<{ run_id: string }>(
    `WITH q AS (
       SELECT q.id, (SELECT e.type FROM events e WHERE e.run_id = q.id ORDER BY e.id DESC LIMIT 1) AS last FROM runs q
       WHERE q.status = 'queued'
         AND (SELECT e.type FROM events e WHERE e.run_id = q.id ORDER BY e.id DESC LIMIT 1) IN ('run.waiting_comfy', 'run.waiting_memory')
       ORDER BY q.id FOR UPDATE)
     INSERT INTO events (run_id, type, payload)
     SELECT q.id, CASE q.last WHEN 'run.waiting_memory' THEN 'run.memory_back' ELSE 'run.comfy_back' END, '{}'::jsonb FROM q
     RETURNING run_id`,
  )
  await ring(pool, r.rows.map((x) => x.run_id))
  return r.rowCount ?? 0
}

export type CancelOutcome =
  | { kind: 'not_found' }
  | { kind: 'finished'; status: RunStatus } // «уже готово»: стоп опоздал
  | { kind: 'cancelled' } // работы на карте не было — остановлен сразу
  | { kind: 'cancelling' } // просьба записана, гасить задачу будет воркер

/**
 * «Стоп», слой 1 — база (урок 04). Только запись: флаг `cancel_requested`, статус и событие одной транзакцией.
 * До карты отмену доводит воркер (он увидит флаг), сервер ComfyUI не зовёт.
 *
 * - Прогон ещё не трогал карту (`queued` без отправленных шагов, `waiting_approval`) — сразу `cancelled`, шаги тоже.
 * - Идёт (`running`) или стоит в очереди, но его задача осталась на карте, — `cancelling`: это «просьба принята».
 * - Уже `cancelling` — ничего не меняем и второго события не пишем: повторное нажатие безвредно.
 * - Закончен — отказ: «готово» выиграло гонку.
 *
 * `FOR UPDATE` берёт замок строки: воркер, который в этот миг пишет «прогон готов», ждёт нашего коммита и
 * перепроверяет своё условие `status = 'running'` уже на новой строке — и получает 0 строк. И наоборот. Поэтому
 * исход гонки один, кто бы ни был первым; и событие пишется после обновления строки (порядок номеров = порядок коммитов).
 */
export async function requestCancel(pool: pg.Pool, id: string): Promise<CancelOutcome> {
  if (!isUuid(id)) return { kind: 'not_found' }
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const { rows } = await c.query<{ status: RunStatus }>('SELECT status FROM runs WHERE id = $1 FOR UPDATE', [id])
    const status = rows[0]?.status
    let out: CancelOutcome
    if (!status) out = { kind: 'not_found' }
    else if (status === 'cancelling') out = { kind: 'cancelling' }
    else if (status === 'succeeded' || status === 'failed' || status === 'cancelled') out = { kind: 'finished', status }
    else {
      const onCard = status === 'running'
        || (await c.query("SELECT 1 FROM steps WHERE run_id = $1 AND status IN ('submitting', 'submitted') LIMIT 1", [id])).rowCount! > 0
      if (onCard) {
        // Аренду не трогаем: у идущего прогона её держит воркер, у отпущенного её нет — и claim такой возьмёт сразу.
        await c.query("UPDATE runs SET status = 'cancelling', cancel_requested = true, updated_at = now() WHERE id = $1 AND status = $2", [id, status])
        await addEvent(c, id, 'run.cancel_requested', { before: status })
        out = { kind: 'cancelling' }
      } else {
        await c.query("UPDATE runs SET status = 'cancelled', cancel_requested = true, lease_owner = NULL, lease_until = NULL, updated_at = now() WHERE id = $1 AND status = $2", [id, status])
        const skipped = await c.query("UPDATE steps SET status = 'cancelled', error = 'прогон остановлен до этого шага', updated_at = now() WHERE run_id = $1 AND seq > 0 AND status = 'pending'", [id])
        await addEvent(c, id, 'run.cancelled', { before: status, spentCredits: 0, notStarted: skipped.rowCount ?? 0 })
        out = { kind: 'cancelled' }
      }
    }
    await c.query('COMMIT')
    return out
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

export type ApproveOutcome =
  | { kind: 'not_found' }
  | { kind: 'not_waiting'; status: RunStatus } // согласие этому прогону не нужно
  | { kind: 'mismatch'; message: string } // «да» сказано не на тот запуск
  | { kind: 'approved'; maxCredits: number }

/**
 * Согласие человека на цену (урок 05, п. 4). Пишет интерфейс после «Да» — у воркера и у модели такого действия нет.
 *
 * Согласие привязано к вопросу: человек присылает отпечаток, на который отвечает. Он должен совпасть с отпечатком
 * из последнего вопроса и с отпечатком прогона, как он есть сейчас (`hashNow`: граф могли поправить после вопроса).
 * Не совпало — ничего не одобрено; если запуск изменился, человеку задаётся новый вопрос.
 *
 * Согласие — запись «до стольких-то секунд карты, на такой-то отпечаток, до такого-то часа». Оно одноразовое:
 * воркер тратит его, когда берёт прогон (`useApproval` в lease.ts), и перед этим сверяет всё заново.
 */
export async function approveRun(pool: pg.Pool, id: string, hash: string, hashNow: string | null, ttlMs: number): Promise<ApproveOutcome> {
  if (!isUuid(id)) return { kind: 'not_found' }
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const { rows } = await c.query<{ status: RunStatus; budget_credits: number; spent_credits: number }>('SELECT status, budget_credits, spent_credits FROM runs WHERE id = $1 FOR UPDATE', [id])
    const run = rows[0]
    const ask = run && (await c.query<{ credits: number; hash: string; reason: string }>(
      `SELECT (payload->>'credits')::int AS credits, payload->>'paramsHash' AS hash, payload->>'reason' AS reason
       FROM events WHERE run_id = $1 AND type = 'run.waiting_approval' ORDER BY id DESC LIMIT 1`, [id])).rows[0]
    let out: ApproveOutcome
    if (!run) out = { kind: 'not_found' }
    else if (run.status !== 'waiting_approval' || !ask) out = { kind: 'not_waiting', status: run.status }
    else if (hash !== ask.hash) out = { kind: 'mismatch', message: 'Согласие пришло на другой запуск, не на тот, о котором спрашивали. Откройте прогон и разрешите ещё раз.' }
    else if (hashNow !== ask.hash) {
      // Запуск изменился после вопроса: прежний вопрос больше ни о чём. Задаём новый — с отпечатком как есть сейчас.
      if (hashNow) await addEvent(c, id, 'run.waiting_approval', { credits: ask.credits, paramsHash: hashNow, budget: run.budget_credits, spent: run.spent_credits, reason: 'запуск изменился после вопроса: граф, параметры или файлы уже другие' })
      out = { kind: 'mismatch', message: hashNow ? 'Запуск изменился после вопроса (граф, параметры или файлы) — посмотрите ещё раз и разрешите заново.' : 'Пайплайна этого прогона больше нет — разрешать нечего.' }
    } else {
      const until = (await c.query<{ t: Date }>('SELECT now() + make_interval(secs => $1) AS t', [ttlMs / 1000])).rows[0]!.t
      await addEvent(c, id, 'approval.granted', { hash, maxCredits: ask.credits, expiresAt: until.toISOString() })
      // Лимит прогона поднимается до одобренного потолка: бронь шагов сверяется уже с ним.
      await c.query(`UPDATE runs SET status = 'queued', budget_credits = GREATEST(budget_credits, $2), updated_at = now() WHERE id = $1`, [id, ask.credits])
      await addEvent(c, id, 'run.approved', { paramsHash: hash, maxCredits: ask.credits })
      out = { kind: 'approved', maxCredits: ask.credits }
    }
    await c.query('COMMIT')
    return out
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}
