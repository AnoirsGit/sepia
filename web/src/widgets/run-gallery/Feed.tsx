import { useEffect, useMemo, useState } from 'react'
import { useRuns } from '@/entities/run/model/store'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { dayTitle, starredCount } from '@/entities/run/lib/rows'
import { IconStar } from '@/shared/ui/icons'
import { Notice } from '@/shared/ui/Panel'
import { SOURCES, loadSource, mergeByTime, saveSource, type FeedEntry, type FeedSource } from '@/entities/comfy/lib/feed'
import { useComfy } from '@/entities/comfy/model/store'
import { ComfyBlock } from './ComfyBlock'
import { QueuedRow } from './QueuedRow'
import { RunBlock } from './RunBlock'

/** Лента прогонов: идущий сверху, очередь компактно, ниже законченные по дням. */
export function Feed() {
  const { feed, loaded, error, refresh } = useRuns()
  const pipelines = usePipelines((s) => s.pipelines)
  const [starOnly, setStarOnly] = useState(false)
  const [source, setSource] = useState<FeedSource>(loadSource)
  const comfy = useComfy()
  const pick = (s: FeedSource) => { setSource(s); saveSource(s) }
  // ComfyUI читаем, только когда его просят: ленте sepia эти файлы не нужны.
  useEffect(() => { if (source !== 'sepia' && !comfy.loaded) void comfy.load() }, [source]) // eslint-disable-line react-hooks/exhaustive-deps
  const withRuns = source !== 'comfy'
  const withComfy = source !== 'sepia' && !starOnly
  const shownFeed = useMemo(() => (!withRuns ? [] : starOnly ? feed.filter((d) => starredCount(d) > 0) : feed), [feed, starOnly, withRuns])
  const anyStar = feed.some((d) => starredCount(d) > 0)
  const { running, queued, days } = useMemo(() => {
    const running = shownFeed.filter((d) => d.run.status === 'running' || d.run.status === 'cancelling')
    const queued = shownFeed.filter((d) => d.run.status === 'queued' || d.run.status === 'waiting_approval')
    // Законченные прогоны и (по выбору) пачки ComfyUI — одной лентой по времени, разбитой по дням.
    const entries: FeedEntry[] = mergeByTime(shownFeed.filter((x) => !['running', 'cancelling', 'queued', 'waiting_approval'].includes(x.run.status)), withComfy ? comfy.batches : [])
    const days: Array<{ title: string; items: FeedEntry[] }> = []
    for (const e of entries) {
      const title = dayTitle(new Date(e.at).toISOString(), Date.now())
      const last = days[days.length - 1]
      if (last?.title === title) last.items.push(e)
      else days.push({ title, items: [e] })
    }
    return { running, queued, days }
  }, [shownFeed, withComfy, comfy.batches])

  if (!loaded) return <p className="text-mute">Загружаю…</p>
  const h = 'mb-2 text-[11px] font-semibold uppercase tracking-widest text-mute'
  return (
    <div>
      {error && <Notice tone="error">{error} Пробую снова сам.</Notice>}
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Что показывать в ленте" className="inline-flex overflow-hidden rounded-md border border-line">
          {SOURCES.map((o) => (
            <button key={o.id} type="button" aria-pressed={source === o.id} onClick={() => pick(o.id)}
              className={`min-h-9 cursor-pointer px-3 text-[13px] ${source === o.id ? 'bg-accent-soft font-medium text-accent' : 'text-mute hover:bg-raise hover:text-ink'}`}>{o.label}</button>
          ))}
        </div>
        {source !== 'comfy' && <button type="button" aria-pressed={starOnly} disabled={!anyStar && !starOnly} onClick={() => setStarOnly((v) => !v)}
          className={`inline-flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-3 text-[13px] disabled:cursor-not-allowed disabled:opacity-50 ${starOnly ? 'border-st-cancelling text-st-cancelling' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>
          <IconStar filled={starOnly} size={15} />только отмеченные
        </button>}
      </div>
      {starOnly && shownFeed.length === 0 && <p className="text-mute">Отмеченных пока нет: нажми звезду на лучшей картинке.</p>}
      {withRuns && feed.length === 0 && !error && <p className="text-mute">Пока ничего нет. Брось картинки в полосу сверху — и выбери, что с ними сделать.</p>}
      {running.length > 0 && (
        <section className="mt-6 first:mt-0">
          <h2 className={h}>Идёт</h2>
          <div className="flex flex-col gap-3">{running.map((d) => <RunBlock key={d.run.id} detail={d} pipeline={pipelineById(pipelines, d.run.pipelineId)} onChanged={refresh} starredOnly={starOnly} />)}</div>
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
          <div className="flex flex-col gap-3">
            {day.items.map((e) => e.kind === 'run'
              ? <RunBlock key={e.detail.run.id} detail={e.detail} pipeline={pipelineById(pipelines, e.detail.run.pipelineId)} onChanged={refresh} starredOnly={starOnly} />
              : <ComfyBlock key={e.batch.id} batch={e.batch} />)}
          </div>
        </section>
      ))}
      {withComfy && (
        <div className="mt-6 flex flex-col items-start gap-2">
          {comfy.error && <Notice tone="error">{comfy.error}</Notice>}
          {!comfy.loaded && <p className="text-mute">Смотрю, что сделал ComfyUI…</p>}
          {comfy.loaded && !comfy.available && <p className="text-mute">Папки ComfyUI/output не нашлось: корень «comfy» не настроен на этом ПК.</p>}
          {comfy.loaded && comfy.available && comfy.batches.length === 0 && !comfy.error && <p className="text-mute">В ComfyUI/output пока нет файлов, кроме результатов самой sepia.</p>}
          {comfy.next && <button type="button" disabled={comfy.busy} onClick={() => void comfy.more()} className="min-h-10 cursor-pointer rounded-md border border-line px-4 text-[13px] hover:bg-raise disabled:opacity-50">{comfy.busy ? 'Загружаю…' : 'показать ещё'}</button>}
        </div>
      )}
    </div>
  )
}
