import type { Pipeline, Run, RunDetail } from '@contract'
import { countWord } from '@/shared/lib/format'

/** «Апскейл · 20 файлов» / «Товар в сцене · 3 сида». Что считаем — зависит от параметра `each`. */
export function runTitle(run: Run, pipeline: Pipeline | undefined): string {
  const title = pipeline?.title ?? run.pipelineId
  const n = run.steps
  const unit = pipeline?.each?.param === 'seed' ? countWord(n, 'сид', 'сида', 'сидов') : pipeline?.each ? countWord(n, 'файл', 'файла', 'файлов') : ''
  return unit && (n > 1 || pipeline?.each?.param === 'seed') ? `${title} · ${unit}` : title
}

export function stepsDone(d: RunDetail | undefined): number {
  return d ? d.steps.filter((s) => s.status === 'succeeded').length : 0
}

/** Последний известный прогресс текущего шага по потоку событий (0–100). */
export function currentProgress(d: RunDetail): number {
  const cur = d.steps.find((s) => s.status === 'submitted')
  if (!cur) return 0
  for (let i = d.events.length - 1; i >= 0; i--) {
    const e = d.events[i]!
    if (e.type === 'step.progress' && e.payload.seq === cur.seq) return Number(e.payload.progress) || 0
    if (e.type === 'step.submitted' && e.payload.seq === cur.seq) return 0
  }
  return 0
}

/** Общий процент прогона: готовые шаги + доля текущего. */
export function runPercent(d: RunDetail): number {
  if (!d.run.steps) return 0
  return Math.min(100, Math.round(((stepsDone(d) + currentProgress(d) / 100) / d.run.steps) * 100))
}
