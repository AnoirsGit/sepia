import type { ComfyJob, ComfyQueue, Executor, Pipeline, Run } from '@contract'
import { isActive } from '@/entities/run/lib/status'
import { isSameLocalDay } from '@/shared/lib/format'

// Что карта делает и что дальше: порядок и примерное время. Чистые функции, без DOM.

export interface ActiveRun {
  run: Run
  /** Процент текущего шага; null — ComfyUI его не прислал или шаг считает программа. */
  percent: number | null
  /** Процент всего прогона. */
  done: number
  left: number | null
}
export interface NextRun { run: Run; takes: number | null; startAt: number | null }

export interface QueueView {
  active: ActiveRun[]
  next: NextRun[]
  /** Дороже лимита: в очередь встанут после согласия, поэтому никого не держат. */
  asking: Run[]
  /** Свои задачи, чей прогон убран из «Работ»: в списке его нет, а карту он занимает. */
  unlisted: ComfyJob[]
  /** Задачи ComfyUI, которые поставила не sepia. */
  foreign: { running: ComfyJob[]; pending: ComfyJob[] }
  /** Когда дойдёт до задания, поставленного сейчас. null — сказать нечего. */
  freeAt: number | null
  /** Впереди есть то, чью длину мы не знаем: время — нижняя граница, а не прогноз. */
  atLeast: boolean
  /** Почему время неточное или его нет. */
  why: string | null
}

/** Секунд на шаг: по готовым шагам этого прогона, иначе по описанию пайплайна. null — пайплайна нет, гадать не будем. */
function stepSeconds(run: Run, p: Pipeline | undefined): number | null {
  if (run.doneSteps > 0 && run.spentCredits > 0) return run.spentCredits / run.doneSteps
  if (!p) return null
  const byText = p.estPerChar && p.params.find((x) => x.name === p.each?.param)?.type === 'text'
  if (byText && run.items.length) return (run.items.reduce<number>((a, x) => a + String(x).length, 0) / run.items.length) * p.estPerChar!
  return p.estSeconds
}

/** Сколько секунд осталось прогону. */
export function runLeft(run: Run, p: Pipeline | undefined, percent: number | null): number | null {
  const one = stepSeconds(run, p)
  if (one === null) return null
  return Math.max(0, Math.round(one * (Math.max(0, run.steps - run.doneSteps) - (percent ?? 0) / 100)))
}

const byPlace = (a: Run, b: Run) =>
  (a.position ?? Infinity) - (b.position ?? Infinity) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)

export function queueOf({ runs, pipelines, ex, queue, now }: { runs: Run[]; pipelines: Pipeline[]; ex: Executor | null; queue: ComfyQueue | null; now: number }): QueueView {
  const pipe = (r: Run) => pipelines.find((p) => p.id === r.pipelineId)
  const alien = (j: ComfyJob) => j.source !== 'sepia'
  const foreign = { running: (queue?.running ?? []).filter(alien), pending: (queue?.pending ?? []).filter(alien) }

  const unlisted = (queue?.running ?? []).filter((j) => !alien(j) && !runs.some((r) => r.id === j.runId))

  const active = runs.filter((r) => isActive(r.status)).map((run): ActiveRun => {
    const percent = queue?.running.find((j) => j.runId === run.id)?.progress?.percent ?? null
    return { run, percent, done: run.steps ? Math.min(100, Math.round(((run.doneSteps + (percent ?? 0) / 100) / run.steps) * 100)) : 0, left: runLeft(run, pipe(run), percent) }
  })

  const hold = ex?.holdUntil ? Date.parse(ex.holdUntil) : 0
  let at: number | null = Math.max(now, hold)
  let atLeast = false
  let why: string | null = null
  if (foreign.running.length || foreign.pending.length) { atLeast = true; why = 'в ComfyUI стоят задачи не из sepia, и сколько они займут, неизвестно' }
  if (unlisted.length) { atLeast = true; why = 'карта считает прогон, который убран из «Работ»' }
  if (ex?.state === 'starting' || ex?.state === 'sleeping') { atLeast = true; why = 'сначала должен запуститься ComfyUI' }
  if (!ex) { at = null; why = 'пока неизвестно, что с картой' }
  if (ex?.state === 'failed') { at = null; why = 'карта не запускается' }
  if (ex?.state === 'offline') { at = null; why = 'карта не в сети' }
  const add = (seconds: number | null) => {
    if (at === null) return
    if (seconds === null) { at = null; why = 'впереди прогон, длину которого оценить не по чему' } else at += seconds * 1000
  }
  // Идущих обычно один; если их несколько, очередь двинется, когда закончит самый долгий.
  if (active.length) add(active.some((a) => a.left === null) ? null : Math.max(...active.map((a) => a.left!)))

  const next = runs.filter((r) => r.status === 'queued').sort(byPlace).map((run): NextRun => {
    const takes = runLeft(run, pipe(run), null)
    if (run.error) return { run, takes, startAt: null } // сам не пойдёт — и остальных не держит
    const startAt = at
    add(takes)
    return { run, takes, startAt }
  })
  return { active, next, unlisted, asking: runs.filter((r) => r.status === 'waiting_approval'), foreign, freeAt: at, atLeast, why }
}

/** «≈ 20:47», «завтра ≈ 03:10», «не раньше 20:47». */
export function startText(at: number, atLeast: boolean, now: number): string {
  if (at - now < 60_000 && !atLeast) return 'вот-вот'
  const d = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`
  const iso = d.toISOString()
  const day = isSameLocalDay(iso, now) ? '' : isSameLocalDay(iso, now + 86_400_000) ? 'завтра' : `${two(d.getDate())}.${two(d.getMonth() + 1)}`
  return atLeast ? `${day ? `${day}, ` : ''}не раньше ${clock}` : `${day ? `${day} ` : ''}≈ ${clock}`
}
