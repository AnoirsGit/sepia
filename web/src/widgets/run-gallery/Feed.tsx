import { useMemo } from 'react'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { dayTitle } from '@/entities/run/lib/rows'
import { Notice } from '@/shared/ui/Panel'
import { QueuedRow } from './QueuedRow'
import { RunBlock } from './RunBlock'

/** Лента прогонов: идущий сверху, очередь компактно, ниже законченные по дням. */
export function Feed() {
  const { feed, loaded, error, refresh } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const now = Date.now()
  const { running, queued, days } = useMemo(() => {
    const running = feed.filter((d) => d.run.status === 'running' || d.run.status === 'cancelling')
    const queued = feed.filter((d) => d.run.status === 'queued' || d.run.status === 'waiting_approval')
    const days: Array<{ title: string; items: typeof feed }> = []
    for (const d of feed.filter((x) => !['running', 'cancelling', 'queued', 'waiting_approval'].includes(x.run.status))) {
      const title = dayTitle(d.run.updatedAt, Date.now())
      const last = days[days.length - 1]
      if (last?.title === title) last.items.push(d)
      else days.push({ title, items: [d] })
    }
    return { running, queued, days }
  }, [feed])
  void now

  if (!loaded) return <p className="text-mute">Загружаю…</p>
  const h = 'mb-2 text-[11px] font-semibold uppercase tracking-widest text-mute'
  return (
    <div>
      {error && <Notice tone="error">{error} Пробую снова сам.</Notice>}
      {feed.length === 0 && !error && <p className="text-mute">Пока ничего нет. Брось картинки в полосу сверху — и выбери, что с ними сделать.</p>}
      {running.length > 0 && (
        <section className="mt-6 first:mt-0">
          <h2 className={h}>Идёт</h2>
          <div className="flex flex-col gap-3">{running.map((d) => <RunBlock key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} onChanged={refresh} />)}</div>
        </section>
      )}
      {queued.length > 0 && (
        <section className="mt-6 first:mt-0">
          <h2 className={h}>В очереди</h2>
          <div className="flex flex-col gap-2">{queued.map((d) => <QueuedRow key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} />)}</div>
        </section>
      )}
      {days.map((day) => (
        <section key={day.title} className="mt-6">
          <h2 className={h}>{day.title}</h2>
          <div className="flex flex-col gap-3">{day.items.map((d) => <RunBlock key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} onChanged={refresh} />)}</div>
        </section>
      ))}
    </div>
  )
}
