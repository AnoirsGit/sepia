import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { Pipeline, RunDetail } from '@contract'
import { originalUrl } from '@/shared/api'
import { runTitle } from '@/entities/run/lib/summary'
import { formatDuration, secondsBetween } from '@/shared/lib/format'

/** Прогон в очереди — компактно: миниатюры исходников, что это за прогон и сколько ждёт. */
/** Время «сейчас», которое тикает раз в секунду: «ждёт N с» не должно застывать между опросами. */
function useNow(ms: number): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), ms); return () => clearInterval(t) }, [ms])
  return now
}

export function QueuedRow({ detail, pipeline }: { detail: RunDetail; pipeline: Pipeline | undefined }) {
  const { run } = detail
  const now = useNow(1000)
  const names = [...new Set(run.items.map(String))]
  const kindVideo = pipeline?.kind === 'video'
  const est = (pipeline?.estSeconds ?? 0) * run.steps
  const isFile = pipeline?.each && pipeline.params.find((p) => p.name === pipeline.each!.param)?.type !== 'seed'
  return (
    <Link to={`/runs/${run.id}`} className="flex items-center gap-3 rounded-lg border border-line bg-panel p-2 hover:bg-raise">
      <span className="flex shrink-0 -space-x-2">
        {isFile && names.slice(0, 4).map((n) => (
          kindVideo
            ? <video key={n} src={`${originalUrl(n)}#t=0.1`} muted preload="metadata" className="size-10 rounded border-2 border-panel bg-stage object-cover" />
            : <img key={n} src={originalUrl(n)} alt="" loading="lazy" onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-10 rounded border-2 border-panel bg-stage object-cover" />
        ))}
        {isFile && names.length > 4 && <span className="num grid size-10 place-items-center rounded border-2 border-panel bg-raise text-[11px] text-mute">+{names.length - 4}</span>}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{runTitle(run, pipeline)}</span>
        {run.reason && <span className="block truncate text-[12px] text-mute">{run.reason}</span>}
      </span>
      <span className="shrink-0 text-[12px] text-mute">
        {run.error ? <span className="text-st-cancelling">{run.error}</span> : run.status === 'waiting_approval' ? <span className="text-st-approval">дорого — подтверди</span> : <>~{formatDuration(est)} · ждёт {formatDuration(secondsBetween(run.createdAt, now))}</>}
      </span>
    </Link>
  )
}
