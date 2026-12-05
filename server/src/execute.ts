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
import { openAsBlob } from 'node:fs'
import { extname, join } from 'node:path'
import { homedir } from 'node:os'
import type pg from 'pg'
import type { Media, NewRun } from '../../shared/types.ts'
import type { Config } from './config.ts'
import type { Catalog, LoadedPipeline, Workflow } from './pipelines.ts'
import { journalPlan, NeedsApproval, parkForApproval, reserve, RunCancelled, useApproval, writeStep, type Lease } from './lease.ts'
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
import { probeVideo } from './probe.ts'
import { ComfyInterrupted, ComfyJobLost, ComfyUnreachable, StepDeadline, StopRequested, type ComfyClient, type ComfyFile, type ComfyOutcome } from './providers/comfy.ts'
import { stepPromptId } from './stepid.ts'
import { RunPaused } from './executor.ts'

export interface ExecDeps {
  pool: pg.Pool
  config: Config
  catalog: Catalog
  comfy: ComfyClient
  log?: (m: string) => void
  /** Проверка на границе шагов: фраза — владелец играет, прогон надо отпустить; null — работаем дальше. */
  pause?: () => Promise<string | null>
  /** Который час (для {date} и {time} в именах). Свои часы нужны только тестам. */
  now?: () => Date
  /** Нажат ли «Стоп» (шаг 4): воркер читает флаг `cancel_requested` из базы и отдаёт его сюда. */
  stop?: () => boolean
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
    for (const it of input.items) if (typeof it === 'string') originals.set(it, isFsItem(it) ? fsBase(it) : (await readOriginal(d.config.dataDir, it)) ?? it)
    const req: NewRun = { pipelineId: input.pipeline, params: input.params, items: input.items, ...(input.vary ? { vary: input.vary } : {}), ...(input.save ? { save: input.save } : {}) }
    const plan = planOutputs({
      pipeline: lp.pipeline, req, runId: lease.runId, now: d.now?.() ?? new Date(), root: '',
      originalOf: (n) => originals.get(n),
      taken: (p) => takenIn(root.path, p),
    })
    const files: PlannedFile[] = plan.files.map((f) => ({ path: f.path, ...(f.skip ? { skip: true } : {}) }))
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

/** Выполнить шаги прогона; потеря аренды (LeaseLost) в любом месте — тихая остановка: всем владеет уже другой воркер. */
export async function executeRun(d: ExecDeps, lease: Lease, alive: () => boolean): Promise<void> {
  try {
    await executeSteps(d, lease, alive)
  } catch (e) {
    if (e instanceof LeaseLost) { d.log?.(e.message); return }
    throw e
  }
}

async function executeSteps(d: ExecDeps, lease: Lease, alive: () => boolean): Promise<void> {
  const log = d.log ?? (() => {})
  const { rows } = await d.pool.query<{ input: RunInput }>('SELECT input FROM runs WHERE id = $1', [lease.runId])
  const input = rows[0]!.input
  const lp = d.catalog.items.get(input.pipeline)
  if (!lp) throw new Error(`нет пайплайна «${input.pipeline}»`)

  // Корень записи: из save.root, по умолчанию outputs. Писать можно только в rw (запрос это уже проверил; здесь — на случай,
  // что roots.json поменяли между постановкой и шагом).
  const rootId = input.save?.root ?? 'outputs'
  const root = d.config.roots.find((r) => r.id === rootId)
  if (!root) throw new Error(`корня «${rootId}» больше нет в roots.json`)
  if (root.mode !== 'rw') throw new Error(`корень «${rootId}» только для чтения: туда не пишем`)

  // Журнал шагов: шаг 0 — план имён, дальше по шагу на файл и вариант. Вид шага сверяем до любой работы: если журнал
  // писал другой код (вставили шаг, номера сдвинулись), останавливаемся, а не подставляем чужой результат.
  const steps = await d.pool.query<{ seq: number; status: string; kind: string }>('SELECT seq, status, kind FROM steps WHERE run_id = $1 AND seq > 0 ORDER BY seq', [lease.runId])
  const wrong = steps.rows.find((s) => s.kind !== 'generate')
  if (wrong) throw new Error(`шаг ${wrong.seq}: в журнале ${wrong.kind}, в коде generate`)
  const plan = await planOnce(d, lease, lp, input, root, steps.rows.length)
  const files = plan.files
  // Сколько ещё нужно секунд карты: уже списанное плюс оценка шагов, которые не закончены.
  const needNow = async () => {
    const { rows: r } = await d.pool.query<{ spent: number; open: number[] }>(
      `SELECT r.spent_credits AS spent, COALESCE((SELECT array_agg(s.seq) FROM steps s WHERE s.run_id = r.id AND s.seq > 0 AND s.status IN ('pending', 'submitting', 'submitted') AND s.reserved_credits = 0), '{}') AS open
       FROM runs r WHERE r.id = $1`, [lease.runId])
    return (r[0]?.spent ?? 0) + (r[0]?.open ?? []).reduce((a, seq) => a + (plan.est[seq - 1] ?? 0), 0)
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
    const refused = await useApproval(d.pool, lease, runHash(lp, input), await needNow())
    if (refused === 'lost') throw new LeaseLost()
    if (refused) await park(refused.reason)
  }
  let failed = 0
  let unknown = 0
  let stopped = false
  for (const s0 of steps.rows) {
    if (!alive()) return
    // Список шагов мог устареть, пока шёл прошлый шаг: статус читаем заново, готовое и неясное не трогаем.
    const fresh = await d.pool.query<{ status: string; provider_job_id: string | null }>('SELECT status, provider_job_id FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, s0.seq])
    const s = { seq: s0.seq, status: fresh.rows[0]?.status ?? s0.status }
    if (s.status === 'succeeded' || s.status === 'skipped' || s.status === 'cancelled') continue // готовое не трогаем; остальное — через сверку в doStep
    if (s.status === 'unknown') { unknown++; continue } // исход не выяснен: сам не решаю, решает человек (правило 2)
    if (!alive()) return
    // «Стоп» (безопасная точка — граница шага): новые шаги не начинаем. Если задача шага уже у ComfyUI — её надо погасить
    // и записать, чем кончилось; шаги, до которых не дошли, получат `cancelled` вместе с прогоном (finishCancelled).
    if (stopped || d.stop?.()) {
      stopped = true
      if (s.status !== 'submitting' && s.status !== 'submitted') continue
      try {
        const settled = await stopAtProvider(d, lease, s.seq, fresh.rows[0]?.provider_job_id ?? null, alive)
        if (settled) await collect(d, lp, lease, root, s.seq, files[s.seq - 1]!.path, settled, alive) // успела досчитаться — результат не теряем
      } catch (e) {
        if (e instanceof LeaseLost || e instanceof ComfyUnreachable) throw e
        if (e instanceof StopUnconfirmed) { await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } }); throw e }
        failed++
        await writeFailed(d, lease, s.seq, e)
      }
      continue
    }
    // «Играю до …»: текущий шаг дошёл до конца, новый не начинаем. RunPaused воркер превращает в release с этой причиной.
    const why = await d.pause?.()
    if (why) throw new RunPaused(why)
    const { item, variant } = itemOf(input, s.seq)
    try {
      const planned = files[s.seq - 1]!
      if (planned.skip) {
        // save.onTaken = skip: имя занято на диске — не тратим карту, говорим об этом словами.
        const reason = `имя «${planned.path.split('/').pop()}» уже занято, а в запросе save.onTaken = skip`
        await mustWrite(d, lease, s.seq, { status: 'skipped', error: reason }, { type: 'step.skipped', payload: { reason } })
        continue
      }
      // Бронь до шага (урок 05, п. 5): не хватает бюджета — на карту ничего не ставим, прогон ждёт согласия на новую цену.
      const est = plan.est[s.seq - 1]!
      const booked = await reserve(d.pool, lease, s.seq, est)
      if (booked === 'lost') throw new LeaseLost()
      if (booked === 'over') await park('бюджет кончился посреди прогона')
      await doStep(d, lp, input, lease, root, s.seq, item, variant, planned.path, alive, { limitMs: stepLimitMs(est, plan.fromHistory, d.config.stepDeadline), est, shape: plan.shapes[s.seq - 1] ?? null })
    } catch (e) {
      // Связи нет — это не провал шага: шаг остаётся как был, прогон отпускает воркер (worker.ts → release).
      if (e instanceof LeaseLost) throw e // тихая остановка — в executeRun
      if (e instanceof ComfyUnreachable) throw e
      if (e instanceof NeedsApproval) throw e // прогон уже стоит в waiting_approval — воркер его просто отпускает
      if (e instanceof StepOverdue) { failed++; log(`шаг ${s.seq} упал: ${e.message}`); continue } // срок вышел: шаг погашен и записан
      if (e instanceof StepStopped) { stopped = true; continue } // шаг остановлен и записан — дальше только разбор оставшихся
      // Провайдер не подтвердил остановку до срока: задача могла остаться на карте. Шаг `unknown`, прогон — `failed` (воркер).
      if (e instanceof StopUnconfirmed) { await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } }); throw e }
      if (e instanceof StepUnknown) {
        unknown++
        log(`шаг ${s.seq}: исход неизвестен: ${e.message}`)
        if (!alive()) return
        await mustWrite(d, lease, s.seq, { status: 'unknown', error: e.message, failure: 'outcome_unknown' }, { type: 'step.unknown', payload: { reason: e.message, failure: 'outcome_unknown' } })
        continue
      }
      failed++
      log(`шаг ${s.seq} упал: ${failureOf(e).failure}: ${failureOf(e).message}`)
      if (!alive()) return
      await writeFailed(d, lease, s.seq, e)
    }
  }
  // «Стоп» мог прийти и после последнего шага: человеку обещали остановку — итог `cancelled`, готовое остаётся готовым.
  if (stopped || d.stop?.()) throw new RunCancelled()
  if (failed || unknown) {
    throw new Error([failed ? `упало шагов: ${failed} из ${steps.rows.length}` : '', unknown ? `шагов с неизвестным исходом: ${unknown} — сверьте с ComfyUI вручную` : ''].filter(Boolean).join('; '))
  }
}

/** Аренду перехватил другой воркер (фенсированная запись не прошла): этот воркер обязан остановиться сразу, ничего больше не трогая. */
export class LeaseLost extends Error {
  constructor() { super('аренда прогона потеряна: им уже владеет другой воркер') }
}

/** Фенсированная запись шага; не прошла — аренды больше нет, бросаем LeaseLost. */
async function mustWrite(d: ExecDeps, lease: Lease, seq: number, ...rest: [Parameters<typeof writeStep>[3], Parameters<typeof writeStep>[4], number?]): Promise<void> {
  if (!(await writeStep(d.pool, lease, seq, ...rest))) throw new LeaseLost()
}

/**
 * Записать упавший шаг (шаг 6): вид из закрытого списка, текст для человека, и списать секунды, которые карта
 * отработала до сбоя, — она работала. В событии те же три вещи: по ним журнал считает сбои по видам.
 */
async function writeFailed(d: ExecDeps, lease: Lease, seq: number, e: unknown): Promise<void> {
  const f = failureOf(e)
  const secs = Math.round(f.gpuSeconds * 10) / 10
  await mustWrite(d, lease, seq, { status: 'failed', error: f.message, failure: f.failure }, { type: 'step.failed', payload: { error: f.message, failure: f.failure, gpuSeconds: secs } }, f.gpuSeconds)
}

/** Шаг остановлен по «Стоп», и это уже записано в его строке. */
class StepStopped extends Error {}

/** Шаг погашен, потому что вышел его срок; `failed` уже записан в его строке. */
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
 */
async function stopAtProvider(d: ExecDeps, lease: Lease, seq: number, promptId: string | null, alive: () => boolean, as: StopAs = { status: 'cancelled', error: STOPPED }): Promise<Tracked | null> {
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
        log(`шаг ${seq}: ${as.status === 'cancelled' ? '«Стоп»' : 'срок вышел'} — ${sent ? 'остановка отправлена' : 'задача уже не идёт'} (${promptId})`)
        continue // сразу спросить, чем кончилось
      }
    } catch (e) {
      if (!(e instanceof ComfyUnreachable)) throw e // молчит — спрашиваем снова до срока
    }
    if (Date.now() >= deadline) throw new StopUnconfirmed(`ComfyUI не подтвердил остановку задачи ${promptId} за ${Math.round(d.config.cancelTimeoutMs / 1000)} с — она могла остаться на карте`)
    await new Promise((r) => setTimeout(r, Math.min(d.config.comfyPollMs, 200)))
  }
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
 */
async function startOrReconcile(
  d: ExecDeps, lp: LoadedPipeline, lease: Lease, seq: number, wf: Workflow, prefix: string, alive: () => boolean, limitMs?: number,
): Promise<Tracked | { recovered: ComfyFile }> {
  const log = d.log ?? (() => {})
  const { rows } = await d.pool.query<{ status: string; provider_job_id: string | null; submissions: number; idempotency_key: string }>(
    'SELECT status, provider_job_id, submissions, idempotency_key FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, seq])
  const row = rows[0]!
  if (row.provider_job_id) {
    const state = await d.comfy.job(row.provider_job_id)
    if (state !== 'absent') {
      log(`шаг ${seq}: задача ${row.provider_job_id} у ComfyUI (${state}) — не шлю, жду`)
      if (row.status === 'submitting') await mustWrite(d, lease, seq, { status: 'submitted' }, { type: 'step.reconciled', payload: { promptId: row.provider_job_id, state } })
      return { outcome: await d.comfy.wait(row.provider_job_id, alive, d.stop, limitMs) }
    }
    // ComfyUI о задаче ничего не знает: не принял, перезапускался и забыл историю, или история обрезана. Различить нельзя —
    // поэтому смотрим на единственное, что переживает перезапуск: файл результата.
    const exts = outputExts(lp, wf)
    if (!exts) throw new StepUnknown(`ComfyUI не помнит задачу ${row.provider_job_id}, а проверить, лежит ли результат, нечем: нода сохранения графа незнакома`)
    const found = await d.comfy.findOutput(prefix, exts, row.submissions + 1)
    if (found) {
      log(`шаг ${seq}: ComfyUI забыл задачу, но файл ${found.filename} лежит — забираю его, заново не считаю`)
      return { recovered: found }
    }
    if (row.submissions >= MAX_SUBMISSIONS) throw new StepUnknown(`шаг отправлялся ${row.submissions} раза, и каждый раз задача пропадала без результата — слать в четвёртый раз не буду`)
    log(`шаг ${seq}: задачи ${row.provider_job_id} у ComfyUI нет и файла нет — результата не будет, отправляю заново`)
  }
  if (d.stop?.()) throw new StopRequested(null) // «Стоп» уже нажат — новую задачу на карту не ставим
  const n = row.submissions + 1
  const promptId = stepPromptId(row.idempotency_key, n)
  await mustWrite(d, lease, seq, { status: 'submitting', providerJobId: promptId, submissions: n }, null)
  await d.comfy.submit(wf, promptId)
  await mustWrite(d, lease, seq, { status: 'submitted', providerJobId: promptId }, { type: 'step.submitted', payload: { promptId, submission: n } })
  return { outcome: await d.comfy.wait(promptId, alive, d.stop, limitMs) }
}

async function doStep(
  d: ExecDeps, lp: LoadedPipeline, input: RunInput, lease: Lease, root: Root, seq: number,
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
    values[fp.name] = d.config.comfyInputDir
      ? await placeLocal(d.config.comfyInputDir, real, name)
      : await d.comfy.upload(await openAsBlob(real), name)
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

/** Забрать результат задачи и записать шаг готовым: скачать, положить под именем из плана, `succeeded` и списание — одной транзакцией. */
async function collect(
  d: ExecDeps, lp: LoadedPipeline, lease: Lease, root: Root, seq: number, outPath: string,
  tracked: Tracked | { recovered: ComfyFile }, alive: () => boolean, shape: StepShape | null = null,
) {
  const p = lp.pipeline
  let file: ComfyFile | undefined
  let gpuSeconds = 0
  let recovered = false
  if ('recovered' in tracked) {
    file = tracked.recovered
    recovered = true // время карты неизвестно: история пропала вместе с отметками ComfyUI
  } else {
    file = tracked.outcome.files[0]
    gpuSeconds = tracked.outcome.gpuSeconds
  }
  if (!file) throw new StepFailure('no_result', 'ComfyUI закончил, но файла результата нет')
  const bytes = await d.comfy.download(file)
  // Подобранный файл мог дописаться не до конца (карту выключили посреди записи): картинку проверяем, не берём битую.
  if (recovered && p.kind !== 'video' && !imageSize(bytes)) throw new StepUnknown(`файл ${file.filename} лежит в output ComfyUI, но не открывается как картинка — возможно, запись оборвалась; проверьте вручную`)
  const done = { gpuSeconds }
  // Через guard: готовое не затирается (имя занял чужой файл — станет -2), симлинк наружу не пройдёт. Между этой
  // записью и записью «шаг готов» ниже — щель: умри воркер здесь, следующий придёт сюда же с теми же байтами, и
  // placeOnce узнает свой файл по содержимому, а не положит рядом второй (урок 03, п. 3).
  if (!alive()) throw new LeaseLost() // аренда ушла, пока качали: в папку результатов после этого не пишем
  const placed = await placeOnce(root.path, outPath, bytes)
  if (placed.reused) d.log?.(`шаг ${seq}: файл ${placed.rel} уже лежит с прошлой попытки — второй раз не пишу`)
  const abs = placed.real
  outPath = placed.rel

  const media = await mediaOf(p.kind, abs, bytes)
  const url = root.id === 'outputs'
    ? `/api/files/outputs/${outPath.split('/').map(encodeURIComponent).join('/')}`
    : `/api/fs/file?root=${encodeURIComponent(root.id)}&path=${encodeURIComponent(outPath)}`
  const result = { url, path: outPath, ...(root.id === 'outputs' ? {} : { root: root.id }), gpuSeconds: Math.round(done.gpuSeconds * 10) / 10, ...media, ...(shape ? { est: shape } : {}) }
  await mustWrite(d, lease, seq, { status: 'succeeded', result }, { type: 'step.succeeded', payload: { gpuSeconds: result.gpuSeconds, path: outPath.replace(homedir(), '~'), ...(recovered ? { recovered: true } : {}) } }, done.gpuSeconds)
}

async function mediaOf(kind: string, abs: string, bytes: Uint8Array): Promise<Media> {
  if (kind === 'video') {
    const v = await probeVideo(abs)
    return { kind: 'video', width: v.width, height: v.height, seconds: v.seconds, bytes: bytes.length }
  }
  const s = imageSize(bytes)
  return { kind: 'image', width: s?.width ?? null, height: s?.height ?? null, seconds: null, bytes: bytes.length }
}
