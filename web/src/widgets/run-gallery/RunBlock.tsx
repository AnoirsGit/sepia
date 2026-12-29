import { Link } from 'react-router'
import type { Pipeline, RunDetail } from '@contract'
import { RunStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { runHeading } from '@/entities/run/lib/summary'
import { isPartial } from '@/entities/run/lib/status'
import { repeatPath } from '@/entities/pipeline/lib/media'
import { gpuTotal, secondsLeft } from '@/entities/run/lib/rows'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { formatClock, formatDuration } from '@/shared/lib/format'
import { IconRepeat } from '@/shared/ui/icons'
import { RunMenu } from './RunMenu'
import { RunRows } from './RunRows'

const joinHeading = (h: { who: string; extra: string; loras: string }) => [h.extra.startsWith('×') ? [h.who, h.extra].filter(Boolean).join(' ') : [h.who, h.extra].filter(Boolean).join(' · '), h.loras].filter(Boolean).join(' · ')

/** Блок прогона в ленте: заголовок, при необходимости ход со временем «ещё ~6 мин», и ряды крупных превью. */
export function RunBlock({ detail, pipeline, onChanged }: { detail: RunDetail; pipeline: Pipeline | undefined; onChanged: () => void }) {
  const { run } = detail
  const h = runHeading(run, pipeline), rest = joinHeading(h)
  const active = run.status === 'running' || run.status === 'cancelling'
  const pct = run.steps ? Math.round((run.doneSteps / run.steps) * 100) : 0
  const gpu = gpuTotal(detail) || run.spentCredits
  const left = active ? secondsLeft(detail, pipeline) : 0
  return (
    <article className="card" aria-label={`${h.what} ${h.who}`}>
      <header className={`card-head !flex-nowrap relative ${active ? '!border-b-0' : ''}`}>
        <div className="min-w-0 flex-1">
          <Link to={`/runs/${run.id}`} className="block truncate text-[14px] font-medium underline-offset-4 hover:underline">
            {h.what}{rest && <span className="font-normal text-mute"> · {rest}</span>}
          </Link>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            {run.status !== 'succeeded' && <RunStatusBadge status={run.status} />}
            {isPartial(run) && <span className="badge text-st-cancelling">готово частично: {run.doneSteps} из {run.steps}</span>}
            {active && <span className="num text-[12px]">{run.doneSteps} из {run.steps}{left > 0 ? `, ещё ~${formatDuration(left)}` : ''}</span>}
            <span className="num text-[12px] text-mute">{formatClock(run.createdAt)}{gpu ? ` · видеокарта: ${formatDuration(gpu)}` : ''}</span>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {active ? <StopButton run={run} onDone={onChanged} />
            : !run.command && <Link to={repeatPath(pipeline, run.id)} title="Те же файлы и настройки — поменяй, что нужно" aria-label="Повторить с другими настройками" className="btn btn-plain"><IconRepeat /><span className="max-sm:hidden">Повторить</span></Link>}
          <RunMenu detail={detail} />
        </div>
      </header>
      {/* Ход прогона — сама линия под заголовком: у законченного на её месте обычная рамка, и блок не меняет высоту. */}
      {active && (
        <div className="bar !h-0.5 !rounded-none !bg-line" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Ход прогона">
          <div style={{ width: `${pct}%` }} />
        </div>
      )}
      {run.error && run.status !== 'succeeded' && <p className="border-b border-line px-4 py-2 text-[13px] text-st-fail">{run.error}</p>}
      <div className="p-3 md:p-4"><RunRows detail={detail} pipeline={pipeline} size="feed" collapseAfter={3} /></div>
    </article>
  )
}
