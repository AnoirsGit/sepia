import { Link } from 'react-router'
import type { Pipeline, RunDetail } from '@contract'
import { RunStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { runHeading } from '@/entities/run/lib/summary'
import { isPartial } from '@/entities/run/lib/status'
import { gpuTotal, secondsLeft } from '@/entities/run/lib/rows'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { formatClock, formatDuration } from '@/shared/lib/format'
import { RunMenu } from './RunMenu'
import { RunRows } from './RunRows'

const joinHeading = (h: { who: string; extra: string; loras: string }) => [h.extra.startsWith('×') ? [h.who, h.extra].filter(Boolean).join(' ') : [h.who, h.extra].filter(Boolean).join(' · '), h.loras].filter(Boolean).join(' · ')

/** Блок прогона в ленте: заголовок, при необходимости ход со временем «ещё ~6 мин», и ряды крупных превью. */
export function RunBlock({ detail, pipeline, onChanged, starredOnly }: { detail: RunDetail; pipeline: Pipeline | undefined; onChanged: () => void; starredOnly?: boolean }) {
  const { run } = detail
  const h = runHeading(run, pipeline)
  const active = run.status === 'running' || run.status === 'cancelling'
  const pct = run.steps ? Math.round((run.doneSteps / run.steps) * 100) : 0
  const gpu = gpuTotal(detail) || run.spentCredits
  const left = active ? secondsLeft(detail, pipeline) : 0
  return (
    <article className="rounded-lg border border-line bg-panel p-3 md:p-4" aria-label={`${h.what} ${h.who}`}>
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link to={`/runs/${run.id}`} className="min-w-0 basis-full truncate text-[15px] font-semibold hover:underline sm:basis-0 sm:flex-1">
          {h.what}<span className="font-normal text-mute"> · {joinHeading(h)}</span>
        </Link>
        {run.status !== 'succeeded' && <RunStatusBadge status={run.status} />}
        {isPartial(run) && <span className="text-st-cancelling">готово частично: {run.doneSteps} из {run.steps}</span>}
        <span className="text-[12px] text-mute">{formatClock(run.createdAt)}{gpu ? ` · видеокарта: ${formatDuration(gpu)}` : ''}</span>
        {active && <StopButton run={run} onDone={onChanged} />}
        <RunMenu detail={detail} />
      </header>
      {active && (
        <div className="mt-2 flex items-center gap-3">
          <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-raise" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Ход прогона">
            <div className="h-full bg-st-running transition-[width] duration-700" style={{ width: `${pct}%` }} />
          </div>
          <span className="shrink-0 text-[12px] text-mute">{run.doneSteps} из {run.steps}{left > 0 ? ` · ещё ~${formatDuration(left)}` : ''}</span>
        </div>
      )}
      {run.error && run.status !== 'succeeded' && <p className="mt-2 text-st-fail">{run.error}</p>}
      <div className="mt-3"><RunRows detail={detail} pipeline={pipeline} size="feed" collapseAfter={3} starredOnly={starredOnly} /></div>
    </article>
  )
}
