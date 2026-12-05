// Шаг 6: журнал — числа урока agent-execution/06-failed-runs по своим прогонам за период.
//
// Всё считается из тех же таблиц, что ведут прогон: runs (исход и списание), steps (вид сбоя), events (когда «готово»,
// что случалось по дороге). Отдельной таблицы метрик нет: журнал прогонов и есть трасса.
import type pg from 'pg'
import { FAILURES, type Failure, type FailureRow, type Journal } from '../../shared/types.ts'

/** Перцентиль ближайшим рангом: значение из списка, которого не превышают p% измерений (урок 06, п. 3). */
export function nearestRank(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)]!
}

const IN_FLIGHT = new Set(['queued', 'running', 'cancelling']) // исхода ещё нет — ни в числитель, ни в знаменатель
const tenth = (x: number) => Math.round(x * 10) / 10

/** `days` — за сколько последних суток (по времени постановки); 0 — за всё время. */
export async function journal(pool: pg.Pool, days: number): Promise<Journal> {
  const { rows: runs } = await pool.query<{ id: string; status: string; pipeline: string; spent: number; created_at: Date }>(
    `SELECT id, status, input->>'pipeline' AS pipeline, spent_credits AS spent, created_at FROM runs
     WHERE $1::int = 0 OR created_at >= now() - make_interval(days => $1::int)`, [days])
  const ids = runs.map((r) => r.id)
  const { rows: marks } = await pool.query<{ run_id: string; comfy_down: boolean; reclaimed: boolean; over_budget: boolean; done_at: Date | null }>(
    `SELECT run_id,
       bool_or(type = 'run.waiting_comfy') AS comfy_down,
       bool_or(type = 'run.reclaimed') AS reclaimed,
       bool_or(type = 'run.waiting_approval') AS over_budget,
       min(created_at) FILTER (WHERE type = 'run.succeeded') AS done_at
     FROM events WHERE run_id = ANY($1::uuid[]) GROUP BY run_id`, [ids])
  // Упавшие шаги: вид — в строке шага, секунды карты до сбоя — в его событии (с шага 6; раньше их не писали).
  const { rows: bad } = await pool.query<{ run_id: string; seq: number; failure: Failure; error: string | null; updated_at: Date; gpu: number }>(
    `SELECT s.run_id, s.seq, s.failure, s.error, s.updated_at,
       COALESCE((SELECT (e.payload->>'gpuSeconds')::float8 FROM events e
                 WHERE e.run_id = s.run_id AND e.type IN ('step.failed', 'step.unknown') AND (e.payload->>'seq')::int = s.seq
                 ORDER BY e.id DESC LIMIT 1), 0) AS gpu
     FROM steps s WHERE s.run_id = ANY($1::uuid[]) AND s.status IN ('failed', 'unknown')
     ORDER BY s.updated_at`, [ids])
  const resubmitted = (await pool.query<{ n: number }>('SELECT count(*)::int AS n FROM steps WHERE run_id = ANY($1::uuid[]) AND seq > 0 AND submissions > 1', [ids])).rows[0]!.n

  const by = new Map(marks.map((m) => [m.run_id, m]))
  const count = (pred: (r: (typeof runs)[number]) => boolean) => runs.filter(pred).length
  const succeeded = runs.filter((r) => r.status === 'succeeded')
  const cancelled = count((r) => r.status === 'cancelled')
  // Знаменатель: остановленные человеком вынесены (урок 06, п. 2), ещё идущие — тоже; ждущие согласия остаются.
  const denominator = runs.length - cancelled - count((r) => IN_FLIGHT.has(r.status))
  const gpuSeconds = runs.reduce((a, r) => a + r.spent, 0)
  const times = succeeded.flatMap((r) => { const at = by.get(r.id)?.done_at; return at ? [Math.round((at.getTime() - r.created_at.getTime()) / 1000)] : [] }).sort((a, b) => a - b)
  const unknownRuns = new Set(bad.filter((b) => b.failure === 'outcome_unknown').map((b) => b.run_id))

  const groups = new Map<Failure, FailureRow & { runIds: Set<string> }>()
  for (const b of bad) { // по времени: последний записанный случай остаётся в `last`
    const g = groups.get(b.failure) ?? { failure: b.failure, steps: 0, runs: 0, gpuSeconds: 0, runIds: new Set<string>(), last: { runId: b.run_id, seq: b.seq, error: b.error, at: '' } }
    g.steps++; g.gpuSeconds += b.gpu; g.runIds.add(b.run_id)
    g.last = { runId: b.run_id, seq: b.seq, error: b.error, at: b.updated_at.toISOString() }
    groups.set(b.failure, g)
  }
  const failures = [...groups.values()]
    .map(({ runIds, ...g }) => ({ ...g, runs: runIds.size, gpuSeconds: tenth(g.gpuSeconds) }))
    .sort((a, b) => b.steps - a.steps || FAILURES.indexOf(a.failure) - FAILURES.indexOf(b.failure))

  const pipes = new Map<string, { pipelineId: string; runs: number; gpuSeconds: number }>()
  for (const r of runs) { const p = pipes.get(r.pipeline) ?? { pipelineId: r.pipeline, runs: 0, gpuSeconds: 0 }; p.runs++; p.gpuSeconds += r.spent; pipes.set(r.pipeline, p) }

  return {
    days,
    runs: { total: runs.length, succeeded: succeeded.length, failed: count((r) => r.status === 'failed'), cancelled, open: count((r) => IN_FLIGHT.has(r.status) || r.status === 'waiting_approval') },
    doneShare: denominator > 0 ? succeeded.length / denominator : null,
    counted: denominator,
    gpuSeconds,
    costPerDone: succeeded.length ? gpuSeconds / succeeded.length : null,
    timeToDone: times.length ? { p50: nearestRank(times, 50), p95: nearestRank(times, 95), n: times.length } : null,
    asked: count((r) => !!by.get(r.id)?.over_budget || unknownRuns.has(r.id)),
    resubmitted,
    failures,
    incidents: {
      comfyDown: count((r) => !!by.get(r.id)?.comfy_down),
      reclaimed: count((r) => !!by.get(r.id)?.reclaimed),
      stopped: cancelled,
      overBudget: count((r) => !!by.get(r.id)?.over_budget),
    },
    pipelines: [...pipes.values()].sort((a, b) => b.gpuSeconds - a.gpuSeconds || b.runs - a.runs),
  }
}
