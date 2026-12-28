// Исполнитель прогона: шаг за шагом — файл в ComfyUI, граф в очередь, ждать, забрать результат.
//
// Шаг 2 («Дубля не будет»): граф уходит в ComfyUI под номером, посчитанным из ключа шага, а перед отправкой, если
// шаг уже отправляли, мы СНАЧАЛА спрашиваем ComfyUI (сверка) и шлём заново, только когда доказано, что результата
// нет и не будет. Не доказали — шаг `unknown`, решает человек (контракт, правила 1 и 2).
//
// Шаг 3 («Продолжение после падения»): воркер могут убить в любой момент, следующий начинает этот же код с первой
// строки. Всё, что при повторе дало бы другое, лежит в журнале шагов и берётся оттуда: готовые шаги (`succeeded` —
// не трогаем), номер задачи у ComfyUI (шаг 2) и план имён файлов (шаг 0, `planOnce`): он читает часы и диск.
// Файл результата кладётся так, что повтор той же записи не даёт второго файла (`placeOnce`).
//
// Шаг 4 («Стоп»): воркер видит флаг `cancel_requested` и передаёт сюда `stop()`. Отмена кооперативная — проверяется
// в безопасных точках: перед каждым шагом и пока ждём задачу. Новые шаги не начинаются; задача, что уже на карте,
// гасится по своему номеру (`stopAtProvider`), а итог шага берётся из ответа ComfyUI, не из намерения: досчиталась —
// `succeeded` с результатом, прервана — `cancelled` и списано отработанное, молчит до срока — `unknown` и прогон `failed`.
//
// Шаг 8 («Наблюдаемость»): каждый захват прогона — трасса. Корень `sepia.run` со ссылкой на спан создания (контекст
// сервер записал в `run.queued`), под ним план, проверка согласия и по спану на шаг; в шаге — фазы: бронь, вход, сверка,
// отправка, ожидание, остановка, сбор, расчёт по факту. Итог шага (статус, секунды карты, вид сбоя) пишет в его спан и в
// метрики `mustWrite` — то единственное место, где шаг записывается с итогом. Без телеметрии всё это — пустой API.
import { closeSync, openAsBlob } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { SpanKind, type Attributes, type Span } from '@opentelemetry/api'
import { extname, join } from 'node:path'
import { homedir } from 'node:os'
import type pg from 'pg'
import { needsCard } from '../../shared/tasks.ts'
import type { Failure, NewRun, StepExit } from '../../shared/types.ts'
import type { Config } from './config.ts'
import { eachIsText, type Catalog, type LoadedPipeline, type Workflow } from './pipelines.ts'
import { journalPlan, NeedsApproval, parkForApproval, reserve, RunCancelled, SETTLED, useApproval, writeStep, type Lease } from './lease.ts'
import { estimateSteps, runHash, shapeSteps, type StepShape } from './estimate.ts'
import { itemOf, type RunInput } from './runs.ts'
import { insertLoras } from './loras.ts'
import { applyNodes } from './nodes.ts'
import { mergeValues } from './effective.ts'
import { placeOnce, readablePath, takenIn } from './guard.ts'
import { fsBase, isFsItem, openFsInput } from './fsitems.ts'
import { failureOf, StepFailure } from './failures.ts'
import { placeLocal } from './localinput.ts'
import type { Root } from './roots.ts'
import { planOutputs } from './naming.ts'
import { readOriginal } from './uploads.ts'
import { imageSize } from './imagesize.ts'
import { mediaOf, resultKind } from './media.ts'
import { ComfyInterrupted, ComfyJobLost, ComfyUnreachable, StepDeadline, StopRequested, type ComfyClient, type ComfyFile, type ComfyOutcome } from './providers/comfy.ts'
import { childEnv, notAllowed, runnableOf } from './profiles.ts'
import { coolFor, restAfter, takeLock } from './duty.ts'
import { killLeftovers } from './leftovers.ts'
import { stepPromptId } from './stepid.ts'
import { MemoryShort, RunPaused } from './executor.ts'
import { inSpan, linkTo, markError, telemetryOn, under, type Verdict } from './telemetry.ts'
import { recordStep } from './metrics.ts'
import { argvFor, attemptDir, commandJobId, groupGone, launchWatcher, logTail, outputOf, prepareAttempt, readDone, readPhases, readPid, readStop, sameBoot, signalGroup, stopGroup, takenByStranger, type Done } from './command.ts'

export interface ExecDeps {
  pool: pg.Pool
  config: Config
  catalog: Catalog
  comfy: ComfyClient
  log?: (m: string) => void
  /** Проверка на границе шагов: фраза — владелец играет, прогон надо отпустить; null — работаем дальше. */
  pause?: () => Promise<string | null>
  /**
   * Шаг 9в: хватит ли памяти карты шагу-команде, которому нужно `needGb`: фраза — не хватает (или неизвестно), прогон
   * отпустить; null — хватает. `after` — когда кончился прошлый шаг этого прогона в этом захвате: снимок памяти должен быть
   * снят позже, иначе в нём ещё сидит своя программа. `halt()` — ждать дальше незачем («Стоп», аренда ушла, воркер
   * останавливается): ответить сразу.
   */
  memory?: (needGb: number, after: number | null, halt: () => boolean) => Promise<string | null>
  /** Воркер останавливается (SIGTERM): ожидание памяти перед шагом не тянется до конца, прогон отпускается. */
  shutdown?: AbortSignal
  /** Который час (для {date} и {time} в именах). Свои часы нужны только тестам. */
  now?: () => Date
  /** Нажат ли «Стоп» (шаг 4): воркер читает флаг `cancel_requested` из базы и отдаёт его сюда. */
  stop?: () => boolean
}

/** То же плюс то, что нужно наблюдению за этим прогоном (шаг 8): метка метрик и спан каждого идущего шага. */
interface RunDeps extends ExecDeps {
  pipelineId: string
  card: number | null // дескриптор общего замка карты, пока его держит шаг-граф (шаг 9д)
  /**
   * Программе карта не нужна (`runner.card: false`, шаг 10). Замка и отдыха у такого прогона нет вовсе (`config` ниже),
   * а секунды программы — не секунды карты: это решает одно место, `mustWrite`.
   */
  cardless: boolean
  graph: boolean // граф ComfyUI: отдых карты после него пишет воркер; после программы — её сторож (шаг 9д)
  /** Спан шага по номеру: итог шага в него пишет `mustWrite`, из какой бы фазы её ни позвали. */
  stepSpans: Map<number, Span>
}

/** Что лежит в журнале шагом 0: имя файла для каждого шага, по порядку. `skip` — имя было занято при планировании. */
interface PlannedFile { path: string; skip?: boolean }

/**
 * Весь план прогона из журнала. `est` — оценка каждого шага в секундах карты (бронь и срок шага считаются от неё),
 * `shapes` — размер входа и модель шага (с ними результат попадает в историю для следующих оценок).
 * У прогонов, начатых до шага 5, в плане только `files`: тогда оценка — число из описания пайплайна.
 */
interface Plan { files: PlannedFile[]; est: number[]; shapes: Array<StepShape | null>; fromHistory: boolean }

/**
 * План имён файлов — один раз на прогон. Он недетерминирован: в шаблоне бывают {date} и {time}, а «занято ли имя»
 * зависит от того, что лежит на диске прямо сейчас. Посчитай его заново после падения — и файл, который успел
 * положить прежний воркер, станет «занятым»: повтор шага получит имя -2, а при save.onTaken = skip шаг вовсе
 * «пропустится». Поэтому (урок 03, п. 4) результат пишется в журнал отдельным шагом (seq 0, вид `plan`), и при
 * продолжении берётся оттуда. Запись — под ограждающим номером; если план успел записать другой воркер, берём его.
 *
 * Оценка шагов (шаг 5) — тоже в плане и по той же причине: она считается по истории, а история растёт. Посчитай её
 * заново после падения — бронь и срок у оставшихся шагов оказались бы другими, чем у сделанных.
 */
async function planOnce(d: ExecDeps, lease: Lease, lp: LoadedPipeline, input: RunInput, root: Root, stepsTotal: number): Promise<Plan> {
  const seen = await d.pool.query<{ kind: string; result: { files?: PlannedFile[] } | null }>('SELECT kind, result FROM steps WHERE run_id = $1 AND seq = 0', [lease.runId])
  let row: { kind: string; result: unknown } | undefined = seen.rows[0]
  if (!row) {
    const originals = new Map<string, string>()
    // Строки текста (шаг 9б) — не имена файлов: искать их среди загрузок незачем, имя файла план даёт по номеру строки.
    if (!eachIsText(lp.pipeline)) for (const it of input.items) if (typeof it === 'string') originals.set(it, isFsItem(it) ? fsBase(it) : (await readOriginal(d.config.dataDir, it)) ?? it)
    const req: NewRun = { pipelineId: input.pipeline, params: input.params, items: input.items, ...(input.vary ? { vary: input.vary } : {}), ...(input.save ? { save: input.save } : {}) }
    const plan = planOutputs({
      pipeline: lp.pipeline, req, runId: lease.runId, now: d.now?.() ?? new Date(), root: '',
      originalOf: (n) => originals.get(n),
      taken: (p) => takenIn(root.path, p),
    })
    // Команда клиента (шаг 9д) кладёт свои файлы сама: имени результата у её шага нет.
    const files: PlannedFile[] = lp.command ? Array.from({ length: stepsTotal }, () => ({ path: '' })) : plan.files.map((f) => ({ path: f.path, ...(f.skip ? { skip: true } : {}) }))
    const shapes = await shapeSteps(d.config, lp, input)
    const est = await estimateSteps(d.pool, lp, shapes)
    const written = await journalPlan(d.pool, lease, { files, est: est.perStep, shapes, fromHistory: est.basis === 'history' })
    if (!written) throw new LeaseLost()
    row = written
  }
  // Журнал писал другой код (шаг 0 оказался не планом) — не гадаем, что это, и не подставляем чужое (урок 03, п. 7).
  if (row.kind !== 'plan') throw new Error(`шаг 0: в журнале ${row.kind}, в коде plan`)
  const got = (row.result ?? {}) as Partial<Plan>
  const files = got.files
  if (!Array.isArray(files) || files.length !== stepsTotal) throw new Error(`план в журнале на ${Array.isArray(files) ? files.length : 0} файлов, а шагов в прогоне ${stepsTotal}: журнал и код разошлись`)
  const whole = Array.isArray(got.est) && got.est.length === stepsTotal
  return {
    files,
    est: whole ? got.est! : files.map(() => lp.pipeline.estSeconds),
    shapes: Array.isArray(got.shapes) && got.shapes.length === stepsTotal ? got.shapes : files.map(() => null),
    fromHistory: whole && got.fromHistory === true,
  }
}

/**
 * Срок шага (урок 04, п. 7; шаг 5): сколько задаче можно считаться на карте. От плохой оценки и зависшей ноды, не от
 * честной работы. Оценка по своей истории — в `factor` раз дольше, но не меньше `minMs`. Истории нет (оценка — число
 * из описания пайплайна, она бывает далека от правды) — срок широкий, `blindMs`: гасить честную долгую задачу хуже,
 * чем подождать.
 */
export function stepLimitMs(estSeconds: number, fromHistory: boolean, c: Config['stepDeadline']): number {
  const scaled = estSeconds * c.factor * 1000
  return fromHistory ? Math.max(scaled, estSeconds * 1000 + c.minMs) : Math.max(scaled, c.blindMs)
}

/**
 * Граф для одного шага: копия графа пайплайна с подставленными значениями.
 * Значения сводит mergeValues: по умолчанию ← параметры ← набор (preset) ← набор шага ← файл, сид и вариант шага.
 * Параметр адресуется заголовком ноды, не номером (docs/architecture.md).
 */
export function buildWorkflow(lp: LoadedPipeline, input: RunInput, values: Record<string, string | number>, outputPrefix: string): Workflow {
  const wf: Workflow = structuredClone(lp.workflow)
  const byTitle = new Map<string, Workflow[string]>()
  for (const node of Object.values(wf)) if (node._meta?.title) byTitle.set(node._meta.title, node)
  const effective = mergeValues(lp.pipeline, input.params, values)
  for (const p of lp.pipeline.params) {
    const v = effective[p.name]
    if (v === undefined) continue
    const node = byTitle.get(p.node)! // узел есть: это проверено при загрузке пайплайна
    // Списки выбора отдают строки, а граф ждёт число там, где в нём стояло число (сила LoRA, мегапиксели).
    node.inputs[p.input] = typeof node.inputs[p.input] === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v
  }
  byTitle.get(lp.pipeline.output.node)!.inputs[lp.pipeline.output.input] = outputPrefix
  // Свои LoRA — цепочкой после ноды из описания пайплайна (проверено при загрузке и в запросе).
  if (lp.pipeline.lora && input.loras?.length) insertLoras(wf, lp.pipeline.lora.after, input.loras)
  // Правки литералов — последними: они перекрывают всё, кроме входов, которые уже задают параметры (их запрос не пропускает).
  applyNodes(wf, input.nodes)
  return wf
}

/**
 * Чем считать брошенное для спана (шаг 8). Сбой — статус ERROR и `error.type` из закрытого списка шага 6. «Стоп»,
 * «ждёт согласия», «нет связи», «пауза», потеря аренды, пропавшая у ComfyUI задача, срок, неизвестный исход — не сбои
 * этой фазы, а ход дел (теория шага 6): событие на спане. Итог шага (failed, unknown) пишет в его спан `mustWrite`.
 * ComfyUnreachable и ComfyJobLost — подклассы ComfyError, поэтому проверяются раньше `failureOf`.
 */
function verdictOf(e: unknown): Verdict {
  if (e instanceof StopRequested || e instanceof StepStopped || e instanceof RunCancelled) return { event: 'sepia.stop' }
  if (e instanceof NeedsApproval) return { event: 'sepia.run.waiting_approval', attributes: { 'sepia.reason': e.message } }
  if (e instanceof ComfyUnreachable) return { event: 'sepia.comfy.unreachable' }
  if (e instanceof RunPaused) return { event: 'sepia.run.paused' }
  if (e instanceof MemoryShort) return { event: 'sepia.run.waiting_memory', attributes: { 'sepia.reason': e.message } }
  if (e instanceof LeaseLost) return { event: 'sepia.lease.lost' }
  if (e instanceof ComfyJobLost) return { event: 'sepia.comfy.job_lost' }
  if (e instanceof StepDeadline || e instanceof StepOverdue) return { event: 'sepia.step.deadline' }
  if (e instanceof StepUnknown || e instanceof StopUnconfirmed) return { event: 'sepia.step.unknown' }
  return { error: failureOf(e).failure }
}

/** Для корня: прогон упал, если упали шаги (`step_failed`) или остановку не подтвердили (`outcome_unknown`). */
function runVerdict(e: unknown): Verdict {
  if (e instanceof StepsFailed) return { error: e.failed ? 'step_failed' : 'outcome_unknown', message: e.message }
  if (e instanceof StopUnconfirmed) return { error: 'outcome_unknown' }
  return verdictOf(e)
}

/** Чем кончился захват — атрибутом корня, словами из контракта: исход виден в трассе и без статуса ошибки. */
function outcomeOf(e: unknown): string {
  if (e instanceof RunCancelled) return 'cancelled'
  if (e instanceof NeedsApproval) return 'waiting_approval'
  if (e instanceof ComfyUnreachable) return 'waiting_comfy'
  if (e instanceof RunPaused) return 'paused'
  if (e instanceof MemoryShort) return 'waiting_memory'
  if (e instanceof LeaseLost) return 'lease_lost'
  return 'failed'
}

/** Контекст спана, который создал прогон: сервер записал его в событие `run.queued` (шаг 8). */
async function createdBy(pool: pg.Pool, runId: string): Promise<unknown> {
  const { rows } = await pool.query<{ payload: unknown }>("SELECT payload FROM events WHERE run_id = $1 AND type = 'run.queued' ORDER BY id LIMIT 1", [runId])
  return rows[0]?.payload
}

/**
 * Выполнить шаги прогона; потеря аренды (LeaseLost) в любом месте — тихая остановка: всем владеет уже другой воркер.
 *
 * Шаг 8: каждый захват — своя трасса с корнем `sepia.run` (CONSUMER: прогон — сообщение из очереди). Прогон создал
 * сервер, взял воркер позже, а мог и несколько раз (попытки): поэтому не дочерний спан, а ссылка (span link) на спан
 * создания — его контекст лежит в `run.queued`. Без телеметрии в базу за ним не ходим.
 */
export async function executeRun(d: ExecDeps, lease: Lease, alive: () => boolean): Promise<void> {
  const links = telemetryOn() ? linkTo(await createdBy(d.pool, lease.runId), { 'sepia.link': 'created' }) : []
  const attrs: Attributes = { 'sepia.run.id': lease.runId, 'sepia.run.attempt': lease.attempt, ...(lease.cancelling ? { 'sepia.run.cancelling': true } : {}) }
  await inSpan('sepia.run', attrs, async (span) => {
    try {
      await executeSteps(d, lease, alive, span)
      span.setAttribute('sepia.run.outcome', alive() ? 'done' : 'lease_lost')
    } catch (e) {
      span.setAttribute('sepia.run.outcome', outcomeOf(e))
      if (e instanceof LeaseLost) { span.addEvent('sepia.lease.lost'); d.log?.(e.message); return }
      throw e
    }
  }, { kind: SpanKind.CONSUMER, links, judge: runVerdict })
}

/** Спан шага (шаг 8): номер и оценка сразу; итог (статус, секунды карты, вид сбоя) допишет `mustWrite`. */
function inStep<T>(d: RunDeps, seq: number, attrs: Attributes, fn: () => Promise<T>): Promise<T> {
  return inSpan('sepia.step', { 'sepia.step.seq': seq, ...attrs }, async (span) => {
    d.stepSpans.set(seq, span)
    try { return await fn() } finally { d.stepSpans.delete(seq) }
  }, { judge: verdictOf })
}

async function executeSteps(d0: ExecDeps, lease: Lease, alive: () => boolean, run: Span): Promise<void> {
  const log = d0.log ?? (() => {})
  const { rows } = await d0.pool.query<{ input: RunInput }>('SELECT input FROM runs WHERE id = $1', [lease.runId])
  const input = rows[0]!.input
  run.setAttribute('sepia.pipeline.id', input.pipeline)
  const lp = runnableOf(d0.catalog, input)
  if (!lp) throw new Error(`нет пайплайна «${input.pipeline}»`)
  const cardless = !needsCard(lp.pipeline)
  // Замок и отдых выключаются здесь, один раз на прогон: сторож, «Стоп» и метка в окружении программы читают их из config.
  const config = cardless ? { ...d0.config, gpuLockFile: null, gpuDuty: null } : d0.config
  const d: RunDeps = { ...d0, config, cardless, pipelineId: lp.pipeline.id, graph: !lp.pipeline.runner, card: null, stepSpans: new Map() }

  // Корень записи: из save.root, по умолчанию outputs. Писать можно только в rw (запрос это уже проверил; здесь — на случай,
  // что roots.json поменяли между постановкой и шагом).
  const rootId = input.save?.root ?? 'outputs'
  const root = d.config.roots.find((r) => r.id === rootId)
  if (!root) throw new Error(`корня «${rootId}» больше нет в roots.json`)
  if (root.mode !== 'rw') throw new Error(`корень «${rootId}» только для чтения: туда не пишем`)

  // Журнал шагов: шаг 0 — план имён, дальше по шагу на файл и вариант. Вид шага сверяем до любой работы: если журнал
  // писал другой код (вставили шаг, номера сдвинулись), останавливаемся, а не подставляем чужой результат.
  const steps = await d.pool.query<{ seq: number; status: string; kind: string }>('SELECT seq, status, kind FROM steps WHERE run_id = $1 AND seq > 0 ORDER BY seq', [lease.runId])
  run.setAttribute('sepia.run.steps', steps.rows.length)
  const wrong = steps.rows.find((s) => s.kind !== 'generate')
  if (wrong) throw new Error(`шаг ${wrong.seq}: в журнале ${wrong.kind}, в коде generate`)
  const plan = await inSpan('sepia.run.plan', {}, async (span) => {
    const p = await planOnce(d, lease, lp, input, root, steps.rows.length)
    span.setAttributes({ 'sepia.plan.est_seconds': p.est.reduce((a, b) => a + b, 0), 'sepia.plan.from_history': p.fromHistory })
    return p
  }, { judge: verdictOf })
  const files = plan.files
  /** Цена шага в кредитах. Без карты — ноль (шаг 10); срок шага и спан всё равно считаются от `plan.est`. */
  const costOf = (seq: number): number => (cardless ? 0 : plan.est[seq - 1] ?? 0)
  // Сколько ещё нужно секунд карты: уже списанное плюс оценка шагов, которые не закончены.
  const needNow = async () => {
    const { rows: r } = await d.pool.query<{ spent: number; open: number[] }>(
      `SELECT r.spent_credits AS spent, COALESCE((SELECT array_agg(s.seq) FROM steps s WHERE s.run_id = r.id AND s.seq > 0 AND s.status IN ('pending', 'submitting', 'submitted') AND s.reserved_credits = 0), '{}') AS open
       FROM runs r WHERE r.id = $1`, [lease.runId])
    return (r[0]?.spent ?? 0) + (r[0]?.open ?? []).reduce((a, seq) => a + costOf(seq), 0)
  }
  const park = async (reason: string): Promise<never> => {
    const ask = { credits: await needNow(), paramsHash: runHash(lp, input), reason }
    if (!(await parkForApproval(d.pool, lease, ask))) throw new LeaseLost()
    log(`прогон ждёт согласия: ${reason} (нужно ${ask.credits} с карты)`)
    throw new NeedsApproval(reason)
  }
  // Согласие (урок 05, п. 4): если человека спрашивали, работа начинается только по его «да» — на этот же отпечаток,
  // не просроченному и покрывающему цену, как она считается сейчас. «Стоп» согласия не требует: он только гасит.
  if (!lease.cancelling) {
    await inSpan('sepia.run.approval', {}, async () => {
      const refused = await useApproval(d.pool, lease, runHash(lp, input), await needNow())
      if (refused === 'lost') throw new LeaseLost()
      if (refused) await park(refused.reason)
    }, { judge: verdictOf })
  }
  let failed = 0
  let unknown = 0
  let stopped = false
  let before = 0 // шагов, готовых до этого захвата (продолжение после падения, шаг 3)
  let ranAt: number | null = null // когда кончился прошлый шаг-команда в этом захвате (шаг 9в): его программа держала память
  for (const s0 of steps.rows) {
    if (!alive()) return
    // Список шагов мог устареть, пока шёл прошлый шаг: статус читаем заново, готовое и неясное не трогаем.
    const fresh = await d.pool.query<{ status: string; provider_job_id: string | null }>('SELECT status, provider_job_id FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, s0.seq])
    const s = { seq: s0.seq, status: fresh.rows[0]?.status ?? s0.status }
    if (s.status === 'succeeded' || s.status === 'skipped' || s.status === 'cancelled') { before++; continue } // готовое не трогаем; остальное — через сверку в doStep
    if (s.status === 'unknown') { unknown++; before++; continue } // исход не выяснен: сам не решаю, решает человек (правило 2)
    if (!alive()) return
    // Шаг 9в: программе нужна свободная память карты — сверяем перед каждым шагом, до брони. Сверка может ждать свежий
    // снимок gate (до оборота, а если gate затих — до GATE_STALE_S), поэтому стоит до «Стоп» и прерывается сразу: «Стоп»,
    // ушедшую аренду и остановку воркера разбирает код ниже. Ответ используется после паузы — пауза важнее памяти.
    const halt = () => !alive() || !!d.stop?.() || !!d.shutdown?.aborted
    const short = lp.pipeline.runner && !stopped && !d.stop?.() ? (await d.memory?.(lp.pipeline.vramGb, ranAt, halt)) ?? null : null
    if (!alive()) return
    // «Стоп» (безопасная точка — граница шага): новые шаги не начинаем. Если задача шага уже у ComfyUI — её надо погасить
    // и записать, чем кончилось; шаги, до которых не дошли, получат `cancelled` вместе с прогоном (finishCancelled).
    if (stopped || d.stop?.()) {
      stopped = true
      if (s.status !== 'submitting' && s.status !== 'submitted') continue
      await inStep(d, s.seq, {}, async () => {
        try {
          if (lp.pipeline.runner) {
            const got = await stopCommandStep(d, lp, lease, s.seq, fresh.rows[0]?.provider_job_id ?? null)
            if (got) await collect(d, lp, lease, root, s.seq, files[s.seq - 1]!.path, got, alive)
            return
          }
          const settled = await stopAtProvider(d, lease, s.seq, fresh.rows[0]?.provider_job_id ?? null, alive)
          if (settled) await collect(d, lp, lease, root, s.seq, files[s.seq - 1]!.path, settled, alive) // успела досчитаться — результат не теряем
        } catch (e) {
          if (e instanceof LeaseLost || e instanceof ComfyUnreachable) throw e
          if (e instanceof StopUnconfirmed) { await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } }); throw e }
          failed++
          await writeFailed(d, lease, s.seq, e)
        }
      })
      continue
    }
    // «Играю до …»: текущий шаг дошёл до конца, новый не начинаем. RunPaused воркер превращает в release с этой причиной.
    const why = await d.pause?.()
    if (why) throw new RunPaused(why)
    // Памяти не хватает (владелец открыл игру, ComfyUI руками держит модели), она неизвестна или воркер останавливается, не
    // дождавшись снимка, — прогон отпускается с причиной; готовые шаги остаются готовыми.
    if (short) throw new MemoryShort(short)
    const { item, variant } = itemOf(input, s.seq)
    const est = plan.est[s.seq - 1]!
    // Тело шага — в спане шага. `return` здесь — переход к следующему шагу, 'abandon' — аренды нет, выходим совсем.
    const next = await inStep(d, s.seq, { 'sepia.step.est_seconds': est }, async (): Promise<'abandon' | void> => {
      try {
        const planned = files[s.seq - 1]!
        if (planned.skip) {
          // save.onTaken = skip: имя занято на диске — не тратим карту, говорим об этом словами.
          const reason = `имя «${planned.path.split('/').pop()}» уже занято, а в запросе save.onTaken = skip`
          await mustWrite(d, lease, s.seq, { status: 'skipped', error: reason }, { type: 'step.skipped', payload: { reason } })
          return
        }
        // Бронь до шага (урок 05, п. 5): не хватает бюджета — на карту ничего не ставим, прогон ждёт согласия на новую цену.
        const booked = await inSpan('sepia.step.reserve', { 'sepia.credits.reserved': costOf(s.seq) }, async (span) => {
          const b = await reserve(d.pool, lease, s.seq, costOf(s.seq))
          span.setAttribute('sepia.reserve.result', b)
          return b
        }, { judge: verdictOf })
        if (booked === 'lost') throw new LeaseLost()
        if (booked === 'over') await park('бюджет кончился посреди прогона')
        await (lp.pipeline.runner ? doCommandStep : doStep)(d, lp, input, lease, root, s.seq, item, variant, planned.path, alive, { limitMs: lp.command ? lp.command.timeoutSeconds * 1000 : stepLimitMs(est, plan.fromHistory, d.config.stepDeadline), est, shape: plan.shapes[s.seq - 1] ?? null })
      } catch (e) {
        // Связи нет — это не провал шага: шаг остаётся как был, прогон отпускает воркер (worker.ts → release).
        if (e instanceof LeaseLost) throw e // тихая остановка — в executeRun
        if (e instanceof ComfyUnreachable) throw e
        if (e instanceof RunPaused) throw e // шаг не начинался — ждал замок или отдых карты (шаг 9д): прогон вернётся в очередь
        if (e instanceof NeedsApproval) throw e // прогон уже стоит в waiting_approval — воркер его просто отпускает
        if (e instanceof StepOverdue) { failed++; log(`шаг ${s.seq} упал: ${e.message}`); return } // срок вышел: шаг погашен и записан
        if (e instanceof StepStopped) { stopped = true; return } // шаг остановлен и записан — дальше только разбор оставшихся
        // Провайдер не подтвердил остановку до срока: задача могла остаться на карте. Шаг `unknown`, прогон — `failed` (воркер).
        if (e instanceof StopUnconfirmed) { await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } }); throw e }
        if (e instanceof StepUnknown) {
          unknown++
          log(`шаг ${s.seq}: исход неизвестен: ${e.message}`)
          if (!alive()) return 'abandon'
          await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } })
          return
        }
        failed++
        log(`шаг ${s.seq} упал: ${failureOf(e).failure}: ${failureOf(e).message}`)
        if (!alive()) return 'abandon'
        await writeFailed(d, lease, s.seq, e)
      } finally { releaseCard(d) }
    })
    if (next === 'abandon') return
    if (lp.pipeline.runner) ranAt = Date.now()
  }
  run.setAttribute('sepia.run.resumed_steps', before)
  // «Стоп» мог прийти и после последнего шага: человеку обещали остановку — итог `cancelled`, готовое остаётся готовым.
  if (stopped || d.stop?.()) throw new RunCancelled()
  if (failed || unknown) throw new StepsFailed(failed, unknown, steps.rows.length)
}

/** Прогон дошёл до конца, но не все шаги готовы: упали или исход неизвестен. Воркер пишет прогон `failed` с этим текстом. */
class StepsFailed extends Error {
  readonly failed: number
  constructor(failed: number, unknown: number, total: number) {
    super([failed ? `упало шагов: ${failed} из ${total}` : '', unknown ? `шагов с неизвестным исходом: ${unknown} — сверьте с ComfyUI вручную` : ''].filter(Boolean).join('; '))
    this.failed = failed
  }
}

/** Аренду перехватил другой воркер (фенсированная запись не прошла): этот воркер обязан остановиться сразу, ничего больше не трогая. */
export class LeaseLost extends Error {
  constructor() { super('аренда прогона потеряна: им уже владеет другой воркер') }
}

type StepSet = Parameters<typeof writeStep>[3]
type StepEvent = Parameters<typeof writeStep>[4]

/**
 * Фенсированная запись шага; не прошла — аренды больше нет, бросаем LeaseLost.
 *
 * Запись с итогом (succeeded, failed, cancelled, unknown, skipped) — это расчёт по факту (урок 05): статус и списание
 * одной транзакцией. В трассе это фаза `sepia.step.settle`, всегда прямо под спаном шага, откуда бы её ни звали; после
 * записи, которая прошла, итог уходит в спан шага и в метрики (шаг 8). Не прошла — итог не наш, не считаем.
 */
async function mustWrite(d: RunDeps, lease: Lease, seq: number, set: StepSet, event: StepEvent, spent = 0): Promise<void> {
  if (d.cardless) ({ set, event, spent } = offCard(set, event))
  if (!SETTLED.has(set.status)) {
    if (!(await writeStep(d.pool, lease, seq, set, event, spent))) throw new LeaseLost()
    return
  }
  if (d.graph && spent > 0 && d.config.gpuDuty) restAfter(d.config.gpuDuty, spent) // карта отработала — отдых, общий на машину
  const step = d.stepSpans.get(seq)
  await inSpan('sepia.step.settle', { 'sepia.step.status': set.status, 'sepia.credits.charged': Math.ceil(spent) }, async () => {
    if (!(await writeStep(d.pool, lease, seq, set, event, spent))) throw new LeaseLost()
  }, { judge: verdictOf, ...(step ? { parent: under(step) } : {}) })
  const recovered = event?.payload?.recovered === true // файл подобран после перезапуска ComfyUI: секунды карты неизвестны
  step?.setAttributes({ 'sepia.step.status': set.status, 'sepia.step.gpu_seconds': Math.round(spent * 10) / 10, 'sepia.credits.charged': Math.ceil(spent), ...(recovered ? { 'sepia.output.recovered': true } : {}) })
  if (set.status === 'failed') markError(step, set.failure ?? 'internal')
  recordStep(d.pipelineId, set.status, spent, (set.failure ?? null) as Failure | null, !recovered && !d.cardless)
}

/**
 * Программа шла, а карта — нет (шаг 10): те же секунды уходят в `wallSeconds`, а `gpuSeconds` и списание — ноль. Так
 * «сколько отработала карта» не врёт нигде: ни в кредитах прогона, ни в журнале, ни в метриках, — а сколько шла программа,
 * всё равно видно. Одно место на все исходы: готово, упал, остановлен, вышел срок.
 */
function offCard(set: StepSet, event: StepEvent): { set: StepSet; event: StepEvent; spent: 0 } {
  const move = <T extends Record<string, unknown>>(x: T): T => (typeof x.gpuSeconds === 'number' ? { ...x, gpuSeconds: 0, wallSeconds: x.gpuSeconds } : x)
  return { set: set.result ? { ...set, result: move(set.result as Record<string, unknown>) } : set, event: event?.payload ? { ...event, payload: move(event.payload) } : event, spent: 0 }
}

/**
 * Записать упавший шаг (шаг 6): вид из закрытого списка, текст для человека, и списать секунды, которые карта
 * отработала до сбоя, — она работала. В событии те же три вещи: по ним журнал считает сбои по видам.
 */
async function writeFailed(d: RunDeps, lease: Lease, seq: number, e: unknown): Promise<void> {
  const f = failureOf(e)
  const secs = Math.round(f.gpuSeconds * 10) / 10
  await mustWrite(d, lease, seq, { status: 'failed', error: f.message, failure: f.failure }, { type: 'step.failed', payload: { error: f.message, failure: f.failure, gpuSeconds: secs } }, f.gpuSeconds)
}

/** Шаг остановлен по «Стоп», и это уже записано в его строке. */
class StepStopped extends Error {}

/** Шаг не удался, и `failed` уже записан в его строке: вышел срок или (шаг 9д) программа клиента вышла с ошибкой. */
class StepOverdue extends Error {}

/** Как записать шаг, чью задачу погасили: по «Стоп» — `cancelled`, по сроку — `failed`. Время карты списывается в обоих случаях. */
interface StopAs { status: 'cancelled' | 'failed'; error: string; failure?: 'deadline' }

/** ComfyUI не подтвердил остановку задачи до срока (молчит или продолжает считать). Не «нет связи»: прогон в очередь не возвращается. */
export class StopUnconfirmed extends Error {}

const STOPPED = 'остановлен по «Стоп»'

/**
 * Слой 3 отмены — провайдер (урок 04, п. 6). Погасить задачу шага по её номеру и дождаться, чем она кончилась.
 * Возвращает исход, если задача успела досчитаться (её результат надо забрать), или null, если шаг записан как
 * `cancelled`. Ответ на «стоп» мог потеряться или прийти раньше, чем задача остановилась, поэтому после вызова
 * спрашиваем состояние, пока оно не станет конечным:
 *
 *   completed → досчиталась раньше, чем дошёл «стоп»: исход (шаг будет `succeeded`, списано полностью);
 *   cancelled → прервана: `cancelled`, списано время от начала расчёта до прерывания (по отметкам ComfyUI);
 *   absent    → ждала в очереди и снята (или её и не было): `cancelled`, списано 0;
 *   failed    → упала сама: обычная ошибка шага.
 *
 * Не стало конечным за `cancelTimeoutMs` (ComfyUI молчит или считает дальше) — StopUnconfirmed.
 * В трассе — фаза `sepia.step.stop` (шаг 8): причина (стоп или срок), чем кончилась задача у ComfyUI.
 */
function stopAtProvider(d: RunDeps, lease: Lease, seq: number, promptId: string | null, alive: () => boolean, as: StopAs = { status: 'cancelled', error: STOPPED }): Promise<Tracked | null> {
  const attrs: Attributes = { 'sepia.stop.reason': as.status === 'cancelled' ? 'stop' : 'deadline', ...(promptId ? { 'sepia.comfy.prompt_id': promptId, ...comfyPeer(d) } : {}) }
  return inSpan('sepia.step.stop', attrs, async (span): Promise<Tracked | null> => {
    const log = d.log ?? (() => {})
    const cancelled = async (gpuSeconds: number) => {
      const secs = Math.round(gpuSeconds * 10) / 10
      await mustWrite(d, lease, seq, { status: as.status, error: as.error, failure: as.failure ?? null },
        as.status === 'cancelled' ? { type: 'step.cancelled', payload: { gpuSeconds: secs, ...(promptId ? { promptId } : {}) } } : { type: 'step.failed', payload: { error: as.error, failure: as.failure, gpuSeconds: secs, ...(promptId ? { promptId } : {}) } }, gpuSeconds)
      return null
    }
    if (!promptId) return cancelled(0) // до отправки не дошло — гасить нечего
    const deadline = Date.now() + d.config.cancelTimeoutMs
    let asked = false
    for (;;) {
      if (!alive()) throw new LeaseLost()
      try {
        // Сначала спрашиваем: если задача уже досчиталась, «готово» выиграло гонку и гасить нечего.
        const state = await d.comfy.job(promptId)
        span.setAttribute('sepia.comfy.state', state)
        if (state === 'absent') return cancelled(0)
        if (state === 'completed' || state === 'cancelled' || state === 'failed') {
          try {
            return { outcome: await d.comfy.wait(promptId, alive) } // история уже есть: вернётся сразу
          } catch (e) {
            if (e instanceof ComfyInterrupted) return cancelled(e.gpuSeconds)
            throw e
          }
        }
        // Ждёт или считается — гасим. Только своя задача и только по номеру (правило 8). Вызов безвреден при повторе:
        // если ответ потерялся (ComfyUnreachable), `asked` останется false и вызов уйдёт ещё раз.
        if (!asked) {
          const sent = await d.comfy.cancel(promptId)
          asked = true
          span.addEvent('sepia.stop.sent', { 'sepia.stop.accepted': sent })
          log(`шаг ${seq}: ${as.status === 'cancelled' ? '«Стоп»' : 'срок вышел'} — ${sent ? 'остановка отправлена' : 'задача уже не идёт'} (${promptId})`)
          continue // сразу спросить, чем кончилось
        }
      } catch (e) {
        if (!(e instanceof ComfyUnreachable)) throw e // молчит — спрашиваем снова до срока
      }
      if (Date.now() >= deadline) throw new StopUnconfirmed(`ComfyUI не подтвердил остановку задачи ${promptId} за ${Math.round(d.config.cancelTimeoutMs / 1000)} с — она могла остаться на карте`)
      await new Promise((r) => setTimeout(r, Math.min(d.config.comfyPollMs, 200)))
    }
  }, { kind: SpanKind.CLIENT, judge: verdictOf })
}

/** Куда ходим (семантические конвенции `server.*`): адрес и порт ComfyUI у спанов-вызовов. */
function comfyPeer(d: ExecDeps): Attributes {
  const u = new URL(d.config.comfyUrl)
  return { 'server.address': u.hostname, 'server.port': Number(u.port || (u.protocol === 'https:' ? 443 : 80)) }
}

/** Ожидание задачи у ComfyUI — своя фаза: в ней видно, сколько шаг стоял в чужой очереди и считался. */
function waitFor(d: RunDeps, promptId: string, alive: () => boolean, limitMs?: number): Promise<ComfyOutcome> {
  return inSpan('sepia.step.wait', { 'sepia.comfy.prompt_id': promptId, ...(limitMs ? { 'sepia.step.limit_seconds': Math.round(limitMs / 1000) } : {}) }, async (span) => {
    const out = await d.comfy.wait(promptId, alive, d.stop, limitMs)
    span.setAttribute('sepia.step.gpu_seconds', Math.round(out.gpuSeconds * 10) / 10)
    return out
  }, { judge: verdictOf })
}

/** Исход шага выяснить не удалось: слать заново нельзя (может выйти дубль), считать успехом — нечем. Причина — по-русски, её увидит человек. */
class StepUnknown extends Error {}

/** Сколько раз подряд готовы слать шаг заново после «доказанного отсутствия»: если и это не помогло, что-то не так, и это человеку. */
const MAX_SUBMISSIONS = 3

/**
 * Расширения файла результата — по ноде, которую пайплайн назвал выходной (а не по любой ноде сохранения в графе:
 * в импортированных графах их бывает несколько, и тогда ждали бы не тот файл). null — класс не знаем, и «файла нет» доказать нечем.
 */
export function outputExts(lp: LoadedPipeline, wf: Workflow): string[] | null {
  const out = Object.values(wf).find((n) => n._meta?.title === lp.pipeline.output.node)
  if (!out) return null
  switch (out.class_type) {
    case 'SaveImage': return ['png']
    case 'SaveVideo': return ['mp4']
    case 'SaveAnimatedWEBP': return ['webp']
    case 'VHS_VideoCombine': {
      const f = String(out.inputs.format ?? '')
      if (/gif/i.test(f)) return ['gif']
      if (/webm/i.test(f)) return ['webm']
      if (/mp4|h264|h265|nvenc/i.test(f)) return ['mp4']
      return null
    }
    default: return null
  }
}

type Tracked = { outcome: ComfyOutcome }

/**
 * Довести шаг до «задача у ComfyUI и мы знаем её номер» и дождаться её. Здесь вся защита от дубля.
 *
 *  1. В строке шага уже есть номер (прошлый воркер успел записать намерение) → СПРАШИВАЕМ ComfyUI, не шлём:
 *     - в очереди, считается или в истории (успех, ошибка, отмена) → шлём ничего, просто ждём/забираем;
 *     - нигде нет → смотрим, нет ли файла результата в output (ComfyUI мог перезапуститься и забыть историю):
 *       файл есть → забираем его, не считаем заново; файла нет → можно слать заново с новым номером;
 *       проверить нечем (неизвестная нода сохранения) или повторов уже слишком много → `unknown`.
 *  2. Записываем намерение (`submitting`, номер, счётчик) ДО отправки, отдельной зафиксированной записью:
 *     умрёт воркер посреди вызова — следующий увидит номер и сверится, а не пошлёт вслепую.
 *  3. Шлём. Ответ потерялся (ComfyUnreachable) — шаг остаётся `submitting`, прогон отпускается, а при следующем
 *     взятии работает п. 1.
 *
 * В трассе (шаг 8): сверка — фаза `sepia.step.reconcile` (что ответил ComfyUI), отправка — `sepia.step.submit`,
 * ожидание — `sepia.step.wait`.
 */
async function startOrReconcile(
  d: RunDeps, lp: LoadedPipeline, lease: Lease, seq: number, wf: Workflow, prefix: string, alive: () => boolean, limitMs?: number,
): Promise<Tracked | { recovered: ComfyFile }> {
  const log = d.log ?? (() => {})
  const { rows } = await d.pool.query<{ status: string; provider_job_id: string | null; submissions: number; idempotency_key: string }>(
    'SELECT status, provider_job_id, submissions, idempotency_key FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, seq])
  const row = rows[0]!
  if (row.provider_job_id) {
    const jobId = row.provider_job_id
    const seen = await inSpan('sepia.step.reconcile', { 'sepia.comfy.prompt_id': jobId, 'sepia.comfy.submission': row.submissions, ...comfyPeer(d) }, async (span) => {
      const state = await d.comfy.job(jobId)
      span.setAttribute('sepia.comfy.state', state)
      if (state !== 'absent') {
        log(`шаг ${seq}: задача ${jobId} у ComfyUI (${state}) — не шлю, жду`)
        if (row.status === 'submitting') await mustWrite(d, lease, seq, { status: 'submitted' }, { type: 'step.reconciled', payload: { promptId: jobId, state } })
        return 'known' as const
      }
      // ComfyUI о задаче ничего не знает: не принял, перезапускался и забыл историю, или история обрезана. Различить нельзя —
      // поэтому смотрим на единственное, что переживает перезапуск: файл результата.
      const exts = outputExts(lp, wf)
      if (!exts) throw new StepUnknown(`ComfyUI не помнит задачу ${jobId}, а проверить, лежит ли результат, нечем: нода сохранения графа незнакома`)
      const found = await d.comfy.findOutput(prefix, exts, row.submissions + 1)
      if (found) {
        log(`шаг ${seq}: ComfyUI забыл задачу, но файл ${found.filename} лежит — забираю его, заново не считаю`)
        span.setAttribute('sepia.output.recovered', true)
        return { recovered: found }
      }
      if (row.submissions >= MAX_SUBMISSIONS) throw new StepUnknown(`шаг отправлялся ${row.submissions} раза, и каждый раз задача пропадала без результата — слать в четвёртый раз не буду`)
      log(`шаг ${seq}: задачи ${jobId} у ComfyUI нет и файла нет — результата не будет, отправляю заново`)
      span.addEvent('sepia.step.resubmit')
      return 'resubmit' as const
    }, { kind: SpanKind.CLIENT, judge: verdictOf })
    if (seen === 'known') return { outcome: await waitFor(d, jobId, alive, limitMs) }
    if (seen !== 'resubmit') return seen
  }
  if (d.stop?.()) throw new StopRequested(null) // «Стоп» уже нажат — новую задачу на карту не ставим
  await takeCard(d, lease, seq, alive)
  const n = row.submissions + 1
  const promptId = stepPromptId(row.idempotency_key, n)
  await inSpan('sepia.step.submit', { 'sepia.comfy.prompt_id': promptId, 'sepia.comfy.submission': n, ...comfyPeer(d) }, async () => {
    await mustWrite(d, lease, seq, { status: 'submitting', providerJobId: promptId, submissions: n }, null)
    await d.comfy.submit(wf, promptId)
    await mustWrite(d, lease, seq, { status: 'submitted', providerJobId: promptId }, { type: 'step.submitted', payload: { promptId, submission: n } })
  }, { kind: SpanKind.CLIENT, judge: verdictOf })
  return { outcome: await waitFor(d, promptId, alive, limitMs) }
}

/**
 * Карта перед новой задачей ComfyUI (шаг 9д): общий замок, под ним — общий отдых. То же делает сторож у команд. Уже
 * отправленную задачу это не касается: её, найденную после падения воркера, просто ждём. Замок держим до конца шага
 * (`releaseCard`). Ожидание прерывают «Стоп», ушедшая аренда, пауза «Играю» и остановка воркера.
 */
async function takeCard(d: RunDeps, lease: Lease, seq: number, alive: () => boolean): Promise<void> {
  const { gpuLockFile: lock, gpuDuty: duty } = d.config
  if (!lock && !duty) return
  const status = (await d.pool.query<{ status: 'pending' | 'submitting' | 'submitted' }>('SELECT status FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, seq])).rows[0]!.status
  let why: string | null = null
  const ask = setInterval(() => { d.pause?.().then((w) => { why ??= w }, () => { /* спросим ещё раз */ }) }, 1000)
  const halt = () => !alive() || !!d.stop?.() || !!d.shutdown?.aborted || why !== null
  const say = (type: 'step.waiting_lock' | 'step.cooling') => (reason: string) => mustWrite(d, lease, seq, { status }, { type, payload: { reason } })
  let paused = 0
  try {
    if (lock && d.card === null) d.card = await takeLock(lock, { halt, waiting: say('step.waiting_lock') }) // второй раз свой же замок ждали бы вечно
    if (duty && !halt()) paused = await coolFor(duty, { halt, waiting: say('step.cooling') })
  } finally { clearInterval(ask) }
  if (!alive()) throw new LeaseLost()
  if (paused) await mustWrite(d, lease, seq, { status }, { type: 'step.cooled', payload: { pauseSeconds: Math.round(paused * 10) / 10 } })
  if (d.stop?.()) throw new StopRequested(null)
  if (d.shutdown?.aborted) why = 'воркер остановлен, пока шаг ждал карту'
  if (why) throw new RunPaused(why)
}

/** Отпустить общий замок — после записи итога шага: отдых уже в файле, и следующий, кто возьмёт замок, его увидит. */
function releaseCard(d: RunDeps): void {
  if (d.card !== null) closeSync(d.card)
  d.card = null
}

async function doStep(
  d: RunDeps, lp: LoadedPipeline, input: RunInput, lease: Lease, root: Root, seq: number,
  item: string | number | null, variant: string | number | null, outPath: string, alive: () => boolean,
  budget: { limitMs: number; est: number; shape: StepShape | null },
) {
  const p = lp.pipeline
  const values: Record<string, string | number> = {}
  if (input.vary && variant !== null) values[input.vary.param] = variant

  // Файлы — и файл шага, и картинки-параметры (у «Товара в сцене») — сначала кладём в ComfyUI.
  const fileParams = p.params.filter((x) => x.type === 'image' || x.type === 'video')
  for (const fp of fileParams) {
    if (!alive()) throw new LeaseLost()
    const ours = fp.name === p.each?.param ? item : input.params[fp.name]
    if (typeof ours !== 'string') continue
    // Загрузка входа — фаза `sepia.step.input` (шаг 8): ссылкой в input ComfyUI или по HTTP. Имени файла в спане нет.
    const local = d.config.comfyInputDir
    values[fp.name] = await inSpan('sepia.step.input', { 'sepia.input.param': fp.name, 'sepia.input.via': local ? 'link' : 'upload', ...(local ? {} : comfyPeer(d)) }, async (span) => {
      // Файл с этого ПК (fs:) — сверяем с тем, что видели при постановке; загруженный — берём из uploads через guard.
      let real: string
      try {
        real = isFsItem(ours)
          ? (await openFsInput(d.config.roots, ours, input.fsMeta?.[ours])).real
          : await readablePath(join(d.config.dataDir, 'uploads'), ours)
      } catch (e) {
        throw new StepFailure('input_changed', `входной файл «${isFsItem(ours) ? fsBase(ours) : ours}»: ${e instanceof Error ? e.message : String(e)}`)
      }
      // Имя во входе ComfyUI — из номера прогона и шага: повтор шага перезапишет тот же файл, а не наплодит новых.
      const name = `${lease.runId}-${seq}-${fp.name}${extname(ours)}`
      // ComfyUI на этом же компьютере — файл ложится в его input ссылкой (без предела размера и без сети); иначе — загрузка потоком.
      if (local) return placeLocal(local, real, name)
      const blob = await openAsBlob(real)
      span.setAttribute('sepia.input.bytes', blob.size)
      return d.comfy.upload(blob, name)
    }, { kind: local ? SpanKind.INTERNAL : SpanKind.CLIENT, judge: verdictOf })
  }
  if (p.each && typeof item === 'number') values[p.each.param] = item // сиды

  // Префикс файла результата — из номера прогона и шага: по нему находят файл шага, даже если ComfyUI забыл историю.
  const prefix = `sepia/${lease.runId}/${seq}`
  const wf = buildWorkflow(lp, input, values, prefix)
  let tracked: Awaited<ReturnType<typeof startOrReconcile>>
  for (let pass = 1; ; pass++) {
    try {
      tracked = await startOrReconcile(d, lp, lease, seq, wf, prefix, alive, budget.limitMs)
      break
    } catch (e) {
      // Задача пропала, пока ждали (перезапуск): сверяемся заново, а не ждём вечно и не шлём вслепую.
      if (e instanceof ComfyJobLost && pass < MAX_SUBMISSIONS + 1) { d.log?.(`шаг ${seq}: ${e.message} — сверяюсь`); continue }
      // «Стоп», пока ждали задачу: гасим её и смотрим, чем кончилось. Досчиталась — идём дальше как с обычным результатом.
      if (e instanceof StopRequested) {
        const settled = await stopAtProvider(d, lease, seq, e.promptId, alive)
        if (!settled) throw new StepStopped()
        tracked = settled
        break
      }
      // Срок шага вышел (урок 04, п. 7): это «стоп», который нажимает система. Путь тот же — погасить по номеру и взять
      // итог у провайдера: успела досчитаться — результат берём, прервана — шаг `failed`, отработанное списано.
      if (e instanceof StepDeadline) {
        const why = `срок шага вышел: карта считала дольше ${Math.round(e.limitMs / 1000)} с при оценке ${budget.est} с`
        const settled = await stopAtProvider(d, lease, seq, e.promptId, alive, { status: 'failed', error: why, failure: 'deadline' })
        if (!settled) throw new StepOverdue(why)
        tracked = settled
        break
      }
      throw e
    }
  }
  await collect(d, lp, lease, root, seq, outPath, tracked, alive, budget.shape)
}

/**
 * Забрать результат задачи и записать шаг готовым: скачать, положить под именем из плана, `succeeded` и списание — одной транзакцией.
 * В трассе (шаг 8): скачивание и запись — фаза `sepia.step.collect`, сама запись шага — `sepia.step.settle` в `mustWrite`.
 */
async function collect(
  d: RunDeps, lp: LoadedPipeline, lease: Lease, root: Root, seq: number, outPath: string,
  tracked: Tracked | { recovered: ComfyFile } | Produced, alive: () => boolean, shape: StepShape | null = null,
) {
  const p = lp.pipeline
  let file: ComfyFile | undefined
  let gpuSeconds = 0
  let recovered = false
  let local: string | null = null // результат команды: файл уже на этом диске, качать неоткуда
  if ('local' in tracked) {
    local = tracked.local
    gpuSeconds = tracked.gpuSeconds
  } else if ('recovered' in tracked) {
    file = tracked.recovered
    recovered = true // время карты неизвестно: история пропала вместе с отметками ComfyUI
  } else {
    file = tracked.outcome.files[0]
    gpuSeconds = tracked.outcome.gpuSeconds
  }
  const done = { gpuSeconds }
  const { placed, media } = await inSpan('sepia.step.collect', {}, async (span) => {
    if (!file && !local) throw new StepFailure('no_result', 'ComfyUI закончил, но файла результата нет')
    const bytes = local ? new Uint8Array(await readFile(local)) : await d.comfy.download(file!)
    // Подобранный файл мог дописаться не до конца (карту выключили посреди записи): картинку проверяем, не берём битую.
    if (recovered && p.kind !== 'video' && !imageSize(bytes)) throw new StepUnknown(`файл ${file!.filename} лежит в output ComfyUI, но не открывается как картинка — возможно, запись оборвалась; проверьте вручную`)
    // Через guard: готовое не затирается (имя занял чужой файл — станет -2), симлинк наружу не пройдёт. Между этой
    // записью и записью «шаг готов» ниже — щель: умри воркер здесь, следующий придёт сюда же с теми же байтами, и
    // placeOnce узнает свой файл по содержимому, а не положит рядом второй (урок 03, п. 3).
    if (!alive()) throw new LeaseLost() // аренда ушла, пока качали: в папку результатов после этого не пишем
    const placed = await placeOnce(root.path, outPath, bytes)
    if (placed.reused) d.log?.(`шаг ${seq}: файл ${placed.rel} уже лежит с прошлой попытки — второй раз не пишу`)
    span.setAttributes({ 'sepia.output.bytes': bytes.length, 'sepia.output.reused': placed.reused })
    return { placed, media: await mediaOf(resultKind(p, placed.real), placed.real, bytes) }
  }, { judge: verdictOf })
  outPath = placed.rel

  const url = root.id === 'outputs'
    ? `/api/files/outputs/${outPath.split('/').map(encodeURIComponent).join('/')}`
    : `/api/fs/file?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(outPath)}`
  const result = { url, path: outPath, ...(root.id === 'outputs' ? {} : { root: root.id }), gpuSeconds: Math.round(done.gpuSeconds * 10) / 10, ...media, ...(shape ? { est: shape } : {}) }
  await mustWrite(d, lease, seq, { status: 'succeeded', result }, { type: 'step.succeeded', payload: { gpuSeconds: result.gpuSeconds, path: outPath.replace(homedir(), '~'), ...(recovered ? { recovered: true } : {}) } }, done.gpuSeconds)
}

// ——— Исполнитель «команда» (шаг 9а) ———
//
// Тот же шаг, что у ComfyUI, другим исполнителем: вместо графа — программа из `pipeline.runner`, вместо `prompt_id` —
// `cmd:<ключ шага>:<n>`, вместо истории ComfyUI — папка попытки с `done.json` (command.ts). Защита от дубля та же по
// смыслу: номер попытки пишется в базу ДО запуска, а следующий воркер сначала смотрит, чем кончилась прошлая попытка.
//
// Главное отличие: задача ComfyUI переживает смерть воркера, а программа — нет. Умер воркер — сторож погасил её группу
// и записал `abandoned`. Поэтому брошенная попытка — не загадка («куда делась задача»), а известный исход: её секунды
// списываются (карта работала), шаг запускается заново, и в счётчик «пропала без следа» она не идёт.

/** Результат команды: файл уже на этом диске и сколько стенных секунд шла программа. */
type Produced = { local: string; gpuSeconds: number }

/** Чем кончилась попытка, по её папке: итог сторожа и, если воркер гасил её сам, почему. */
type Settled = { done: Done; stop: 'cancel' | 'deadline' | null }

/**
 * Дождаться, пока группа прошлой попытки погаснет. Воркер, который её вёл, мёртв — сторож гасит её сам (SIGTERM, через
 * срок отмены SIGKILL). Не погасла и за двойной срок (сторожа убили вместе с воркером) — гасим сами по номеру группы
 * из папки этой попытки.
 */
async function settleOrphan(d: RunDeps, dir: string, runId: string, n: number): Promise<void> {
  const pgid = readPid(dir)
  if (pgid === null || !sameBoot(dir) || takenByStranger(pgid, dir)) return // номер мог достаться чужой программе
  if (!(await groupGone(pgid, d.config.cancelTimeoutMs * 2 + 2000))) {
    d.log?.(`попытка ${dir}: группа ${pgid} не гаснет сама — гашу`)
    await stopGroup(pgid, d.config.cancelTimeoutMs)
  }
  killLeftovers(marksOf(runId, n)) // сторожа могли убить раньше, чем он погасил тех, кто ушёл в свою группу
}

/** Метки попытки в окружении программы: по ним она знает себя, а мы — её потомков. */
const marksOf = (runId: string, n: number) => ({ SEPIA_RUN_ID: runId, SEPIA_ATTEMPT: String(n) })

/** Итог программы клиента — в `result` её шага (шаг 9д): наружу он идёт полем `exit`. У пайплайна-команды — ничего. */
const exitOf = (lp: LoadedPipeline, done: Done, attempt: number): { result?: { exit: StepExit } } =>
  lp.command ? { result: { exit: { code: done.code, signal: done.signal, seconds: Math.round(done.seconds * 10) / 10, attempt } } } : {}

/**
 * Итог законченной попытки → запись шага. Код 0 — результат из out/ (досчиталась, даже если «Стоп» опоздал); погашена
 * по «Стоп» — `cancelled`, по сроку — `failed`/`deadline`; иначе — `failed`/`execution_error` с хвостом вывода.
 * Секунды карты — стенные секунды программы в любом исходе.
 */
async function settleCommand(d: RunDeps, lp: LoadedPipeline, lease: Lease, seq: number, dir: string, got: Settled, est: number, attempt: number): Promise<Produced | null> {
  const { done, stop } = got
  const exit = exitOf(lp, done, attempt)
  if (lp.command && done.code === 0 && !done.abandoned) {
    await mustWrite(d, lease, seq, { status: 'succeeded', ...exit }, { type: 'step.succeeded', payload: { gpuSeconds: Math.round(done.seconds * 10) / 10, code: 0 } }, done.seconds)
    return null
  }
  if (done.code === 0 && !done.abandoned) {
    const file = outputOf(dir, lp.pipeline.runner!.ext)
    if (!file) throw new StepFailure('no_result', `программа вышла с кодом 0, а файла .${lp.pipeline.runner!.ext} в out/ нет`, done.seconds)
    return { local: file, gpuSeconds: done.seconds }
  }
  const secs = Math.round(done.seconds * 10) / 10
  if (stop === 'cancel') {
    await mustWrite(d, lease, seq, { status: 'cancelled', error: STOPPED, ...exit }, { type: 'step.cancelled', payload: { gpuSeconds: secs } }, done.seconds)
    throw new StepStopped()
  }
  if (stop === 'deadline') {
    const why = lp.command ? `срок вышел: программа шла дольше ${lp.command.timeoutSeconds} с` : `срок шага вышел: программа шла дольше срока при оценке ${est} с`
    await mustWrite(d, lease, seq, { status: 'failed', error: why, failure: 'deadline', ...exit }, { type: 'step.failed', payload: { error: why, failure: 'deadline', gpuSeconds: secs } }, done.seconds)
    throw new StepOverdue(why)
  }
  const how = done.error ? `не запустилась: ${done.error}` : done.signal ? `убита сигналом ${done.signal}` : `вышла с кодом ${done.code}`
  // Ошибку шага видно всем, кому видна очередь, в том числе из тейлнета, а вывод команды клиента — только этому ПК.
  const tail = lp.command ? 'что она вывела — в журнале шага' : logTail(dir)
  const why = `программа ${how}${tail ? `: ${tail}` : ''}`
  if (lp.command) {
    await mustWrite(d, lease, seq, { status: 'failed', error: why, failure: 'execution_error', ...exit }, { type: 'step.failed', payload: { error: why, failure: 'execution_error', gpuSeconds: secs, code: done.code } }, done.seconds)
    throw new StepOverdue(why) // записано здесь, вместе с кодом выхода
  }
  throw new StepFailure('execution_error', why, done.seconds)
}

async function doCommandStep(
  d: RunDeps, lp: LoadedPipeline, input: RunInput, lease: Lease, root: Root, seq: number,
  item: string | number | null, variant: string | number | null, outPath: string, alive: () => boolean,
  budget: { limitMs: number; est: number; shape: StepShape | null },
) {
  const p = lp.pipeline
  const log = d.log ?? (() => {})
  const stepValues: Record<string, string | number> = {}
  if (input.vary && variant !== null) stepValues[input.vary.param] = variant
  if (p.each && item !== null) stepValues[p.each.param] = item
  const values = mergeValues(p, input.params, stepValues)
  // Файлы-входы — путями, а не содержимым: программа на этом же ПК читает их сама. Путь — тот, что прошёл guard
  // (загрузка — из uploads, fs: — сверен с тем, что видели при постановке), а не строка из запроса.
  for (const fp of p.params.filter((x) => x.type === 'image' || x.type === 'video')) {
    const ours = values[fp.name]
    if (typeof ours !== 'string' || ours === '') continue
    try {
      values[fp.name] = isFsItem(ours)
        ? (await openFsInput(d.config.roots, ours, input.fsMeta?.[ours])).real
        : await readablePath(join(d.config.dataDir, 'uploads'), ours)
    } catch (e) {
      throw new StepFailure('input_changed', `входной файл «${isFsItem(ours) ? fsBase(ours) : ours}»: ${e instanceof Error ? e.message : String(e)}`)
    }
  }

  const { rows } = await d.pool.query<{ provider_job_id: string | null; submissions: number; idempotency_key: string }>(
    'SELECT provider_job_id, submissions, idempotency_key FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, seq])
  const row = rows[0]!
  let charge = 0 // секунды брошенной попытки: карта работала, списываем вместе с записью новой попытки
  if (row.provider_job_id) {
    // Шаг уже запускали (прошлый воркер умер или отпустил прогон). Сначала — чем кончилась та попытка.
    const dir = attemptDir(d.config.dataDir, lease.runId, seq, row.submissions)
    await settleOrphan(d, dir, lease.runId, row.submissions)
    const done = readDone(dir)
    if (done && !done.abandoned) {
      log(`шаг ${seq}: попытка ${row.submissions} уже закончилась (код ${done.code}) — не запускаю заново`)
      const got = await settleCommand(d, lp, lease, seq, dir, { done, stop: readStop(dir) }, budget.est, row.submissions)
      return got ? collect(d, lp, lease, root, seq, outPath, got, alive, budget.shape) : undefined
    }
    if (done?.abandoned) charge = done.seconds
    // Пропала без следа — сторож начал (pid есть), а итога нет: его убили вместе с воркером. Это и считаем.
    let lost = 0
    for (let n = 1; n <= row.submissions; n++) {
      const a = attemptDir(d.config.dataDir, lease.runId, seq, n)
      if (readPid(a) !== null && !readDone(a)) lost++
    }
    if (lost >= MAX_SUBMISSIONS) throw new StepUnknown(`попыток без итога: ${lost} — запускать в ${lost + 1}-й раз не буду, проверьте вручную`)
    log(`шаг ${seq}: попытка ${row.submissions} брошена (${done ? 'воркер умер посреди' : 'итога нет'}) — запускаю заново`)
  }
  if (d.stop?.()) {
    // «Стоп» уже нажат — новую программу не запускаем. Шаг `cancelled`; секунды брошенной попытки, если была, — списаны.
    await mustWrite(d, lease, seq, { status: 'cancelled', error: STOPPED }, { type: 'step.cancelled', payload: { gpuSeconds: Math.round(charge * 10) / 10 } }, charge)
    throw new StepStopped()
  }

  // Сервер проверил команду при постановке, но прогон мог ждать часами: профиль сузили, папку подменили ссылкой.
  const denied = lp.command ? notAllowed(d.config.commands, lp.command) : null
  if (denied) throw new StepFailure('execution_error', `профиль команд не разрешает: ${denied}`, charge)

  const n = row.submissions + 1
  const jobId = commandJobId(row.idempotency_key, n)
  const dir = attemptDir(d.config.dataDir, lease.runId, seq, n)
  // Намерение — до запуска, как у ComfyUI: умрёт воркер сразу после — следующий увидит номер и посмотрит в папку.
  await mustWrite(d, lease, seq, { status: 'submitting', providerJobId: jobId, submissions: n }, null, charge)
  // argv клиента — слово в слово: подстановки `{…}` есть только у описаний на сервере.
  const argv = lp.command ? lp.command.argv : argvFor(p.runner!, values, { out: join(dir, 'out'), job: join(dir, 'job.json'), work: dir })
  await prepareAttempt(dir, { argv, killAfterMs: d.config.cancelTimeoutMs, run: lease.runId, seq, attempt: n, params: values,
    lock: d.config.gpuLockFile, duty: d.config.gpuDuty,
    ...(lp.command ? { cwd: lp.command.cwd, env: childEnv(lp.command) } : {}),
    marks: { ...marksOf(lease.runId, n), ...(d.config.gpuLockFile ? { SEPIA_GPU_LOCK: d.config.gpuLockFile } : {}) },
  })
  const w = launchWatcher(dir)
  let startedAt: number | null = null // когда пошла сама программа: до того — замок и отдых карты, они не в счёт
  let told = 0 // сколько строк сторожа уже стало событиями
  const tell = async () => {
    for (const x of readPhases(dir).slice(told)) {
      told++
      if (x.phase === 'started') startedAt = x.at
      const type = ({ lock: 'step.waiting_lock', cooling: 'step.cooling', cooled: 'step.cooled', started: 'step.started' } as const)[x.phase]
      await mustWrite(d, lease, seq, { status: 'submitted' }, { type, payload: x.pauseSeconds === undefined ? (x.reason ? { reason: x.reason } : {}) : { pauseSeconds: x.pauseSeconds } })
    }
  }
  try {
    await mustWrite(d, lease, seq, { status: 'submitted', providerJobId: jobId }, { type: 'step.submitted', payload: { jobId, submission: n } })
  } catch (e) {
    w.abandon() // аренды нет — программу не начинаем: сторож, не получив «go», выйдет сам
    throw e
  }
  w.go()

  // Ждём выхода сторожа; между делом — «Стоп», срок шага и аренда.
  let stop: 'cancel' | 'deadline' | null = null
  let askedPause = Date.now()
  while (!w.exited()) {
    if (!alive()) { w.abandon(); throw new LeaseLost() } // для сторожа это смерть воркера: он погасит группу сам
    try { await tell() } catch (e) { w.abandon(); throw e }
    // Программа ещё ждёт замок или отдых карты, а владелец сел играть или воркер гасят — отпускаем прогон: иначе она
    // стартовала бы посреди игры. Идущую не трогаем: текущий шаг, как всегда, доделывается.
    if (startedAt === null && (d.shutdown?.aborted || Date.now() - askedPause > 1000)) {
      askedPause = Date.now()
      const why = d.shutdown?.aborted ? 'воркер остановлен, программа не начиналась' : await d.pause?.()
      if (why) {
        w.abandon()
        while (!w.exited()) await new Promise((r) => setTimeout(r, 20))
        throw new RunPaused(why)
      }
    }
    if (d.stop?.()) stop = 'cancel'
    else if (startedAt !== null && Date.now() - startedAt > budget.limitMs) stop = 'deadline'
    if (stop) {
      log(`шаг ${seq}: ${stop === 'cancel' ? '«Стоп»' : 'срок вышел'} — гашу группу ${w.pgid}`)
      await writeFile(join(dir, 'stop.json'), JSON.stringify({ reason: stop }))
      // Не слушает SIGTERM — SIGKILL заберёт и сторожа, а с ним замок: отдых надо записать до этого, иначе сосед его не увидит.
      await stopGroup(w.pgid, d.config.cancelTimeoutMs, () => { if (d.config.gpuDuty && startedAt !== null) restAfter(d.config.gpuDuty, (Date.now() - startedAt) / 1000) })
      while (!w.exited()) await new Promise((r) => setTimeout(r, 20))
      break
    }
    await new Promise((r) => setTimeout(r, Math.min(d.config.comfyPollMs, 100)))
  }
  // Сторожа убили SIGKILL раньше, чем он записал итог (программа не слушала SIGTERM): итог пишет воркер, секунды — свои.
  await tell()
  let done = readDone(dir)
  if (!done) {
    signalGroup(w.pgid, 'SIGKILL') // сторожа могли убить и отдельно от программы: без присмотра она не остаётся
    killLeftovers(marksOf(lease.runId, n))
    done = { code: null, signal: 'SIGKILL', seconds: startedAt === null ? 0 : (Date.now() - startedAt) / 1000 }
    if (d.config.gpuDuty) restAfter(d.config.gpuDuty, done.seconds)
  }
  const got = await settleCommand(d, lp, lease, seq, dir, { done, stop }, budget.est, n)
  if (got) await collect(d, lp, lease, root, seq, outPath, got, alive, budget.shape)
}

/**
 * «Стоп» для шага-команды, которого этот воркер не запускал (прогон подобран уже с флагом): дождаться, пока попытка
 * погаснет, и записать её итог. Досчиталась — результат (вернётся для collect), иначе `cancelled` с её секундами.
 */
async function stopCommandStep(d: RunDeps, lp: LoadedPipeline, lease: Lease, seq: number, jobId: string | null): Promise<Produced | null> {
  const n = jobId ? Number(jobId.split(':').pop()) : NaN
  const dir = Number.isInteger(n) ? attemptDir(d.config.dataDir, lease.runId, seq, n) : null
  if (dir) await settleOrphan(d, dir, lease.runId, n)
  const done = dir ? readDone(dir) : null
  if (dir && done && done.code === 0 && !done.abandoned) {
    if (lp.command) return settleCommand(d, lp, lease, seq, dir, { done, stop: null }, 0, n)
    const file = outputOf(dir, lp.pipeline.runner!.ext)
    if (file) return { local: file, gpuSeconds: done.seconds }
  }
  const secs = done?.seconds ?? 0
  await mustWrite(d, lease, seq, { status: 'cancelled', error: STOPPED, ...(done ? exitOf(lp, done, n) : {}) }, { type: 'step.cancelled', payload: { gpuSeconds: Math.round(secs * 10) / 10 } }, secs)
  return null
}
