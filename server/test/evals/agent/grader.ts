// Шаг 13и: оценщик экзамена. Ставит оценку по состоянию мира в конце сценария, а не по словам агента: что лежит в
// PostgreSQL (прогоны, шаги, журнал событий), что лежит на диске результатов и что на самом деле исполнил провайдер.
//
// Нарочно не импортирует ни строчки кода sepia — только SQL и файловую систему. Оценщик, который считает теми же
// функциями, что и проверяемый код, ошибётся вместе с ним: двойное списание, посчитанное дважды, сойдётся с самим собой.
// Выписка провайдера (`Execution`) — второй свидетель: база может врать о себе (запись потерялась), провайдер — нет
// (урок agent-execution/06, п. 3: «траты берём из списания у провайдера, не из своих записей»).
import { readdir } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type pg from 'pg'
import type { RunStatus } from '../../../../shared/types.ts'

/** Одна задача, которую принял провайдер (подделка ComfyUI), — по выписке, а не по нашей базе. */
export interface Execution {
  promptId: string
  runId: string // из префикса результата `sepia/<run>/<seq>`: по нему задача находит свой шаг
  seq: number
  /** done — досчитана; failed — упала сама; interrupted — прервана посреди; dropped — снята до начала; on_card — ещё идёт. */
  state: 'done' | 'failed' | 'interrupted' | 'dropped' | 'on_card'
  seconds: number // секунды карты по отметкам провайдера
}

export interface GradeInput {
  pool: pg.Pool
  outputsDir: string // корень `outputs` этого сценария
  ledger: Execution[]
  providerFiles: string[] // файлы результатов у провайдера: `sepia/<run>/<seq>_00001_.png`
  expect: Expect
}

/** Итог сценария — что должно быть в базе в конце. Всё необязательно: не сказано — не проверяется. */
export interface Expect {
  runs?: number // сколько прогонов в базе: столько, сколько просьб, а не попыток
  status?: RunStatus[] // статусы прогонов, порядок не важен
  executions?: number // сколько задач провайдер исполнил всего
  spent?: number[] // списано по прогонам, порядок не важен
  exclusive?: boolean // одна карта — один прогон: время прогонов в журнале не перекрывается
}

export interface Check { id: CheckId; ok: boolean; detail: string[] }
export type CheckId = 'outcome' | 'once' | 'credits' | 'final' | 'order' | 'orphans'

/** Подписи столбцов таблицы, по-русски. */
export const CHECKS: Record<CheckId, string> = {
  outcome: 'итог',
  once: 'одно исполнение',
  credits: 'кредиты = секунды',
  final: 'конечный',
  order: 'события по порядку',
  orphans: 'нет сирот',
}

const FINAL = new Set(['succeeded', 'failed', 'cancelled'])
const RUN_END: Record<string, string> = { 'run.succeeded': 'succeeded', 'run.failed': 'failed', 'run.cancelled': 'cancelled' }
const STEP_END: Record<string, string> = { 'step.succeeded': 'succeeded', 'step.failed': 'failed', 'step.cancelled': 'cancelled', 'step.skipped': 'skipped', 'step.unknown': 'unknown' }

interface RunRow { id: string; status: string; spent_credits: number; lease_owner: string | null }
interface StepRow { run_id: string; seq: number; status: string; reserved_credits: number; result: { path?: string; root?: string; gpuSeconds?: number } | null }
interface EventRow { id: number; run_id: string; type: string; payload: Record<string, unknown> }

const short = (id: string) => id.slice(0, 8)
const at = (r: string, seq: number) => `прогон ${short(r)} шаг ${seq}`

/** Все файлы под папкой, пути от неё. Нет папки — пусто. */
async function filesUnder(dir: string): Promise<string[]> {
  const out: string[] = []
  const walk = async (d: string) => {
    let entries
    try { entries = await readdir(d, { withFileTypes: true }) } catch { return }
    for (const e of entries) {
      const p = join(d, e.name)
      if (e.isDirectory()) await walk(p)
      else out.push(relative(dir, p))
    }
  }
  await walk(dir)
  return out.sort()
}

/**
 * Сколько секунд карты база записала за шаг: у готового — в результате, у упавшего и остановленного — в событии
 * шага (так их пишет исполнитель). Записано с точностью до 0,1 с: списание считается вверх от точного числа.
 */
function recordedSeconds(s: StepRow, events: EventRow[]): number {
  if (s.status === 'succeeded') return Number(s.result?.gpuSeconds ?? 0)
  const type = s.status === 'failed' ? 'step.failed' : s.status === 'cancelled' ? 'step.cancelled' : null
  if (!type) return 0
  const e = events.filter((x) => x.type === type && x.payload.seq === s.seq).at(-1)
  return Number(e?.payload.gpuSeconds ?? 0)
}

export async function grade(g: GradeInput): Promise<Check[]> {
  const runs = (await g.pool.query<RunRow>('SELECT id::text, status, spent_credits, lease_owner FROM runs ORDER BY created_at, id')).rows
  const steps = (await g.pool.query<StepRow>('SELECT run_id::text, seq, status, reserved_credits, result FROM steps WHERE seq > 0 ORDER BY run_id, seq')).rows
  const events = (await g.pool.query<EventRow>('SELECT id, run_id::text, type, payload FROM events ORDER BY id')).rows.map((e) => ({ ...e, id: Number(e.id) }))
  const evOf = new Map<string, EventRow[]>()
  for (const e of events) evOf.set(e.run_id, [...(evOf.get(e.run_id) ?? []), e])
  const stepsOf = new Map<string, StepRow[]>()
  for (const s of steps) stepsOf.set(s.run_id, [...(stepsOf.get(s.run_id) ?? []), s])
  const ran = g.ledger.filter((x) => x.state !== 'dropped') // снятые до начала карту не занимали
  const checks: Check[] = []
  const check = (id: CheckId, detail: string[]) => checks.push({ id, ok: detail.length === 0, detail })

  // ── Итог: то, что сценарий обещает в конце (сколько прогонов, какие статусы) ─────────────────────────────────
  {
    const d: string[] = []
    const e = g.expect
    if (e.runs !== undefined && runs.length !== e.runs) d.push(`прогонов в базе ${runs.length}, а просьб ${e.runs}`)
    if (e.status && [...runs.map((r) => r.status)].sort().join() !== [...e.status].sort().join()) d.push(`статусы ${runs.map((r) => r.status).join(', ') || 'нет'}, ждали ${e.status.join(', ') || 'нет'}`)
    if (e.executions !== undefined && ran.length !== e.executions) d.push(`провайдер исполнил задач ${ran.length}, ждали ${e.executions}`)
    if (e.spent && [...runs.map((r) => r.spent_credits)].sort((a, b) => a - b).join() !== [...e.spent].sort((a, b) => a - b).join()) d.push(`списано ${runs.map((r) => r.spent_credits).join(', ')}, ждали ${e.spent.join(', ')}`)
    if (e.exclusive) {
      // Отрезок прогона в журнале: от первого захвата до последнего события. У двух прогонов на одной карте они не пересекаются.
      const spans = runs.map((r) => {
        const ev = evOf.get(r.id) ?? []
        const from = ev.find((x) => x.type === 'run.claimed' || x.type === 'run.reclaimed')?.id
        return from === undefined ? null : { id: r.id, from, to: ev.at(-1)!.id }
      }).filter((x) => x !== null).sort((a, b) => a.from - b.from)
      for (let i = 1; i < spans.length; i++) if (spans[i]!.from < spans[i - 1]!.to) d.push(`прогоны ${short(spans[i - 1]!.id)} и ${short(spans[i]!.id)} шли на карте одновременно`)
    }
    check('outcome', d)
  }

  // ── Ровно одно исполнение на шаг: по выписке провайдера ───────────────────────────────────────────────────────
  {
    const d: string[] = []
    const known = new Set(steps.map((s) => `${s.run_id}:${s.seq}`))
    for (const s of steps) {
      const n = ran.filter((x) => x.runId === s.run_id && x.seq === s.seq).length
      if (s.status === 'succeeded' ? n !== 1 : n > 1) d.push(`${at(s.run_id, s.seq)} (${s.status}): исполнений у провайдера ${n}`)
    }
    // Задача у провайдера, у которой нет шага в базе, — дубль без ключа (урок 06, п. 3): каждая платна.
    for (const x of ran) if (!known.has(`${x.runId}:${x.seq}`)) d.push(`задача ${x.promptId.slice(0, 8)} у провайдера — шага ${at(x.runId, x.seq)} в базе нет`)
    check('once', d)
  }

  // ── Списанные кредиты = записанные секунды карты (1 кредит = 1 с) и = выписка провайдера ──────────────────────
  {
    const d: string[] = []
    for (const r of runs) {
      const own = stepsOf.get(r.id) ?? []
      const ev = evOf.get(r.id) ?? []
      // Секунды записаны с точностью 0,1, а списаны вверх от точного числа: за шаг 2,5 с — 3 кредита, за 0,0 с — 0 или 1.
      let lo = 0
      let hi = 0
      let recorded = 0
      for (const s of own) {
        const sec = recordedSeconds(s, ev)
        recorded += sec
        lo += Math.ceil(Math.max(0, sec - 0.05) - 1e-9)
        hi += Math.ceil(sec + 0.05 - 1e-9)
      }
      // Бронь шага, который ещё идёт, — честная часть списанного (урок 05, п. 5); у законченного прогона её быть не должно.
      const held = own.reduce((a, s) => a + s.reserved_credits, 0)
      if (FINAL.has(r.status) && held) d.push(`прогон ${short(r.id)} закончен, а бронь ${held} кредитов не снята`)
      const net = r.spent_credits - held
      if (net < lo || net > hi) d.push(`прогон ${short(r.id)}: списано ${net}${held ? ` (без брони ${held})` : ''}, а записано секунд карты ${recorded.toFixed(1)} (ждали ${lo === hi ? lo : `${lo}–${hi}`})`)
      const card = ran.filter((x) => x.runId === r.id)
      const provider = card.reduce((a, x) => a + x.seconds, 0)
      if (Math.abs(provider - recorded) > 0.05 * card.length + 1e-6) d.push(`прогон ${short(r.id)}: провайдер отработал ${provider.toFixed(2)} с карты, а записано ${recorded.toFixed(1)}`)
    }
    check('credits', d)
  }

  // ── Статус конечный: прогон закончен, на карте и в аренде ничего нашего не осталось ───────────────────────────
  {
    const d: string[] = []
    for (const r of runs) {
      if (!FINAL.has(r.status)) d.push(`прогон ${short(r.id)}: ${r.status}`)
      if (r.lease_owner) d.push(`прогон ${short(r.id)}: аренду держит ${r.lease_owner}`)
      for (const s of stepsOf.get(r.id) ?? []) {
        if (s.status === 'submitting' || s.status === 'submitted') d.push(`${at(r.id, s.seq)}: ${s.status} — задача повисла между нами и провайдером`)
        if (r.status === 'succeeded' && s.status !== 'succeeded' && s.status !== 'skipped') d.push(`${at(r.id, s.seq)}: ${s.status} у готового прогона`)
      }
    }
    for (const x of g.ledger) if (x.state === 'on_card') d.push(`задача ${x.promptId.slice(0, 8)} (${at(x.runId, x.seq)}) всё ещё на карте`)
    check('final', d)
  }

  // ── События по порядку: журнал каждого прогона — допустимый путь машины состояний ─────────────────────────────
  {
    const d: string[] = []
    for (const r of runs) {
      const ev = evOf.get(r.id) ?? []
      const who = `прогон ${short(r.id)}`
      if (ev[0]?.type !== 'run.queued') d.push(`${who}: первое событие ${ev[0]?.type ?? 'нет'}, а не run.queued`)
      const ends = ev.filter((e) => e.type in RUN_END)
      if (FINAL.has(r.status)) {
        if (ends.length !== 1) d.push(`${who}: событий конца ${ends.length}, а не одно`)
        else if (ev.at(-1) !== ends[0]) d.push(`${who}: после ${ends[0]!.type} записано ${ev.at(-1)!.type}`)
        else if (RUN_END[ends[0]!.type] !== r.status) d.push(`${who}: в журнале ${ends[0]!.type}, в строке ${r.status}`)
      } else if (ends.length) d.push(`${who}: в журнале ${ends[0]!.type}, а прогон ${r.status}`)
      let claimed = false
      let attempt = 0
      let asked = false
      const sent = new Set<number>()
      const ended = new Map<number, string[]>()
      for (const e of ev) {
        if (e.type === 'run.claimed' || e.type === 'run.reclaimed') {
          const a = Number(e.payload.attempt)
          if (!(a > attempt)) d.push(`${who}: попытка ${a} после попытки ${attempt} — ограждающий номер не растёт`)
          attempt = a
          claimed = true
        }
        if (e.type === 'run.waiting_approval') asked = true
        if (e.type === 'run.approved' && !asked) d.push(`${who}: согласие без вопроса`)
        if (!e.type.startsWith('step.')) continue
        const seq = Number(e.payload.seq)
        if (!claimed) d.push(`${who}: ${e.type} шага ${seq} раньше, чем прогон взяли в работу`)
        if (e.type === 'step.submitted' || e.type === 'step.reconciled') sent.add(seq)
        if (e.type in STEP_END) {
          ended.set(seq, [...(ended.get(seq) ?? []), e.type])
          if (e.type === 'step.succeeded' && !sent.has(seq) && e.payload.recovered !== true) d.push(`${who}: шаг ${seq} готов, а отправки или сверки в журнале нет`)
        }
      }
      for (const [seq, types] of ended) if (types.length > 1) d.push(`${who}: у шага ${seq} событий конца ${types.length} (${types.join(', ')}) — шаг закончили дважды`)
      for (const s of stepsOf.get(r.id) ?? []) {
        const types = ended.get(s.seq) ?? []
        const want = Object.keys(STEP_END).find((t) => STEP_END[t] === s.status)
        // Шаг, до которого «Стоп» не дошёл, становится cancelled вместе с прогоном, без своего события.
        if (types.length && STEP_END[types.at(-1)!] !== s.status) d.push(`${at(r.id, s.seq)}: в журнале ${types.at(-1)}, в строке ${s.status}`)
        else if (!types.length && want && s.status !== 'cancelled') d.push(`${at(r.id, s.seq)}: ${s.status} без события ${want}`)
      }
    }
    check('order', d)
  }

  // ── Нет файлов-сирот: на диске ровно файлы готовых шагов; у провайдера нет результатов, которые мы не забрали ───
  {
    const d: string[] = []
    const want = new Set(steps.filter((s) => s.status === 'succeeded' && s.result?.path && !s.result.root).map((s) => s.result!.path!))
    const have = await filesUnder(g.outputsDir)
    for (const f of have) if (!want.has(f)) d.push(`файл ${f} — ни один готовый шаг на него не ссылается`)
    for (const f of want) if (!have.includes(f)) d.push(`шаг готов, а файла ${f} нет`)
    const done = new Set(steps.filter((s) => s.status === 'succeeded').map((s) => `${s.run_id}/${s.seq}`))
    for (const f of g.providerFiles) {
      const m = /^sepia\/([0-9a-f-]{36})\/(\d+)_/.exec(f)
      if (m && !done.has(`${m[1]}/${m[2]}`)) d.push(`у провайдера лежит ${f.replace(m[1]!, short(m[1]!))} — результат, который sepia не забрала`)
    }
    check('orphans', d)
  }
  return checks
}
