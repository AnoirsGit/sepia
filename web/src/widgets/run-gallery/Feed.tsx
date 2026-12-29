import { useMemo } from 'react'
import { Link } from 'react-router'
import type { Run, RunDetail } from '@contract'
import { refreshQueue, useQueue } from '@/entities/executor/model/useQueue'
import { ActiveRow } from '@/entities/executor/ui/QueueRows'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { dayTitle } from '@/entities/run/lib/rows'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { Notice } from '@/shared/ui/Panel'
import { AskingBlock, FEED_TITLE, QueueBlock } from './QueueBlock'
import { RunBlock } from './RunBlock'

/**
 * Лента главного экрана: что идёт, что ждёт и что недавно вышло — прогонами, потому что здесь сравнивают варианты
 * одного задания. Искать среди всего готового — «Работы»: там картинки, фильтры и файлы самого ComfyUI.
 */
export function Feed() {
  const { feed, loaded, error, refresh } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const queue = useQueue()
  const { running, days } = useMemo(() => {
    const running: RunDetail[] = []
    const days: Array<{ title: string; items: RunDetail[] }> = []
    for (const d of feed) {
      if (d.run.status === 'running' || d.run.status === 'cancelling') { running.push(d); continue }
      if (d.run.status === 'queued' || d.run.status === 'waiting_approval') continue // их строки — в `queue`: лента знает не всех
      const title = dayTitle(d.run.createdAt, Date.now())
      const last = days[days.length - 1]
      if (last?.title === title) last.items.push(d)
      else days.push({ title, items: [d] })
    }
    return { running, days }
  }, [feed])

  if (!loaded) return <div aria-label="Загружаю" className="flex flex-col gap-4 pt-8">{[0, 1].map((i) => <div key={i} className="card h-72 animate-pulse" />)}</div>
  const pipe = (r: Run) => pipelineById(pipelines, r.pipelineId)
  const block = (d: RunDetail) => <RunBlock key={d.run.id} detail={d} pipeline={pipe(d.run)} onChanged={refresh} />
  // Идёт, а в ленте его уже нет: после него поставили больше тридцати. Картинок здесь не показать — хватит строки с ходом.
  const older = queue.active.filter((a) => !running.some((d) => d.run.id === a.run.id))
  return (
    <div className="flex flex-col gap-7">
      {error && <Notice tone="error">{error} Пробую снова сам.</Notice>}
      <AskingBlock queue={queue} pipelineOf={pipe} />
      {running.length + older.length > 0 && (
        <section>
          <h2 className={FEED_TITLE}>Идёт сейчас</h2>
          <div className="flex flex-col gap-4">
            {older.length > 0 && <ul className="card rows">{older.map((a) => <ActiveRow key={a.run.id} item={a} pipeline={pipe(a.run)} action={<StopButton run={a.run} onDone={refreshQueue} />} />)}</ul>}
            {running.map(block)}
          </div>
        </section>
      )}
      <QueueBlock queue={queue} pipelineOf={pipe} onChanged={refreshQueue} />
      {days.map((day, i) => (
        <section key={day.title}>
          <div className="flex items-baseline justify-between gap-3"><h2 className={FEED_TITLE}>{day.title}</h2>{i === 0 && <Link to="/works" className="quiet">Всё готовое</Link>}</div>
          <div className="flex flex-col gap-4">{day.items.map(block)}</div>
        </section>
      ))}
    </div>
  )
}
