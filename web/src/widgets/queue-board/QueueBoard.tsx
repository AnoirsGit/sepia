import { Link } from 'react-router'
import type { Pipeline, Run } from '@contract'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { RunStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { runTitle } from '@/entities/run/lib/summary'
import { isActive, isFinished, isPartial } from '@/entities/run/lib/status'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { resultWord } from '@/shared/lib/units'
import { formatClock, formatDuration, isSameLocalDay, secondsBetween } from '@/shared/lib/format'

export function QueueBoard() {
  const { runs, loaded, error, refresh } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const now = Date.now()
  const pl = (id: string) => pipelineById(pipelines, id)

  const running = runs.filter((r) => isActive(r.status))
  const queued = runs
    .filter((r) => r.status === 'queued' || r.status === 'waiting_approval')
    .sort((a, b) => (a.position ?? 999) - (b.position ?? 999) || a.createdAt.localeCompare(b.createdAt))
  const finished = runs.filter((r) => isFinished(r.status) && isSameLocalDay(r.updatedAt, now))

  if (!loaded) return <p className="text-mute">Загружаю…</p>
  return (
    <div>
      {error && <Notice tone="error">{error} Пробую снова сам, каждые 2 секунды.</Notice>}

      <SectionTitle>Идёт</SectionTitle>
      {running.length === 0 ? (
        <Panel className="p-3 text-mute">Карта свободна. {queued.length ? 'Следующий прогон возьмут в ближайшую секунду.' : 'Прогонов нет.'}</Panel>
      ) : (
        <div className="flex flex-col gap-2">
          {running.map((r) => <RunningCard key={r.id} run={r} pipeline={pl(r.pipelineId)} onStopped={refresh} />)}
        </div>
      )}

      <SectionTitle>В очереди</SectionTitle>
      {queued.length === 0 ? (
        <p className="text-mute">Очередь пуста.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line bg-panel">
          {queued.map((r) => {
            const est = (pl(r.pipelineId)?.estSeconds ?? 0) * r.steps
            return (
              <li key={r.id}>
                <Link to={`/runs/${r.id}`} className="grid min-h-11 grid-cols-[2rem_1fr] items-center gap-x-2 gap-y-0.5 px-3 py-2 hover:bg-raise sm:grid-cols-[2rem_1fr_auto_auto]">
                  <span className="num text-mute">{r.position ?? '·'}</span>
                  <span className="font-medium">{runTitle(r, pl(r.pipelineId))}</span>
                  <span className="num col-start-2 text-mute sm:col-start-auto">~{formatDuration(est)}</span>
                  <span className="col-start-2 sm:col-start-auto sm:text-right">
                    {r.status === 'waiting_approval' ? <span className="font-medium text-st-approval">ждёт согласия →</span> : r.error ? <span className="font-medium text-st-cancelling">{r.error}</span> : <span className="text-mute">ждёт <span className="num">{formatDuration(secondsBetween(r.createdAt, now))}</span></span>}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}

      <SectionTitle>Закончены сегодня</SectionTitle>
      {finished.length === 0 ? (
        <p className="text-mute">Сегодня ничего не закончилось.</p>
      ) : (
        <ul className="divide-y divide-line rounded-md border border-line bg-panel">
          {finished.map((r) => {
            const pics = r.doneSteps
            return (
              <li key={r.id}>
                <Link to={`/runs/${r.id}`} className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-0.5 px-3 py-2 hover:bg-raise">
                  <RunStatusBadge status={r.status} />
                  <span className="font-medium">{runTitle(r, pl(r.pipelineId))}</span>
                  <span className="num text-mute">{formatClock(r.updatedAt)}</span>
                  <span className="ml-auto text-mute">
                    {r.status === 'succeeded' && <><span className="num">{formatDuration(r.spentCredits)}</span> · {resultWord(pl(r.pipelineId)?.kind, pics)}</>}
                    {isPartial(r) && <span className="text-st-cancelling">готово частично: <span className="num">{r.doneSteps} из {r.steps}</span> · </span>}
                    {r.status === 'failed' && <>упало: {r.error ?? 'причина не записана'}</>}
                    {r.status === 'cancelled' && <>списано <span className="num">{formatDuration(r.spentCredits)}</span></>}
                  </span>
                </Link>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function RunningCard({ run, pipeline, onStopped }: { run: Run; pipeline: Pipeline | undefined; onStopped: () => void }) {
  const done = run.doneSteps
  const pct = run.steps ? Math.round((done / run.steps) * 100) : 0
  // Остаток по описанию пайплайна: оставшиеся шаги × время шага.
  const left = Math.max(0, run.steps - done) * (pipeline?.estSeconds ?? 0)
  return (
    <Panel className="p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <Link to={`/runs/${run.id}`} className="font-semibold hover:underline">{runTitle(run, pipeline)}</Link>
        <span className="num text-mute">шаг {Math.min(done + 1, run.steps)} из {run.steps}</span>
      </div>
      <div className="mt-2 flex items-center gap-3">
        <div className="h-2 flex-1 overflow-hidden rounded-full bg-raise" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Ход прогона">
          <div className="h-full bg-st-running transition-[width] duration-700" style={{ width: `${pct}%` }} />
        </div>
        <span className="num w-10 text-right">{pct}%</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-x-3 text-mute">
          <RunStatusBadge status={run.status} />
          <span>попытка <span className="num">{run.attempt}</span></span>
          <span>потрачено <span className="num">{formatDuration(run.spentCredits)}</span></span>
          <span>ещё ~<span className="num">{formatDuration(left)}</span></span>
        </div>
        <StopButton run={run} onDone={onStopped} />
      </div>
    </Panel>
  )
}
