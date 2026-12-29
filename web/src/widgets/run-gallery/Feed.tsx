import { useMemo } from 'react'
import { Link } from 'react-router'
import type { RunDetail } from '@contract'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { dayTitle } from '@/entities/run/lib/rows'
import { Notice } from '@/shared/ui/Panel'
import { QueuedRow } from './QueuedRow'
import { RunBlock } from './RunBlock'

/**
 * Лента главного экрана: что идёт, что ждёт и что недавно вышло — прогонами, потому что здесь сравнивают варианты
 * одного задания. Искать среди всего готового — «Работы»: там картинки, фильтры и файлы самого ComfyUI.
 */
export function Feed() {
  const { feed, loaded, error, refresh } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const { running, queued, days } = useMemo(() => {
    const running: RunDetail[] = [], queued: RunDetail[] = []
    const days: Array<{ title: string; items: RunDetail[] }> = []
    for (const d of feed) {
      if (d.run.status === 'running' || d.run.status === 'cancelling') { running.push(d); continue }
      if (d.run.status === 'queued' || d.run.status === 'waiting_approval') { queued.push(d); continue }
      const title = dayTitle(d.run.createdAt, Date.now())
      const last = days[days.length - 1]
      if (last?.title === title) last.items.push(d)
      else days.push({ title, items: [d] })
    }
    return { running, queued, days }
  }, [feed])

  if (!loaded) return <div aria-label="Загружаю" className="flex flex-col gap-4 pt-8">{[0, 1].map((i) => <div key={i} className="card h-72 animate-pulse" />)}</div>
  const h = 'mb-2.5 px-1 text-[13px] text-mute'
  const block = (d: RunDetail) => <RunBlock key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} onChanged={refresh} />
  return (
    <div className="flex flex-col gap-7">
      {error && <Notice tone="error">{error} Пробую снова сам.</Notice>}
      {running.length > 0 && <section><h2 className={h}>Идёт сейчас</h2><div className="flex flex-col gap-4">{running.map(block)}</div></section>}
      {queued.length > 0 && (
        <section>
          <h2 className={h}>В очереди</h2>
          <div className="card rows overflow-hidden">{queued.map((d) => <QueuedRow key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} />)}</div>
        </section>
      )}
      {days.map((day, i) => (
        <section key={day.title}>
          <div className="flex items-baseline justify-between gap-3"><h2 className={h}>{day.title}</h2>{i === 0 && <Link to="/works" className="quiet">Всё готовое</Link>}</div>
          <div className="flex flex-col gap-4">{day.items.map(block)}</div>
        </section>
      ))}
    </div>
  )
}
