import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { ComfyJob, ComfyQueue } from '@contract'
import { useRuns } from '@/entities/run/model/store'
import { useExecutor, loadQueue } from '@/entities/executor/model/store'
import { stripOf } from '@/entities/executor/lib/strip'
import { errorText } from '@/shared/api'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { toneBg, toneText } from '@/shared/ui/StateBadge'
import { formatClock } from '@/shared/lib/format'

/** Одна строка очереди. Наша — ссылкой на прогон и с процентами; чужая — серая и без кнопок (правило 8: чужое не трогаем). */
function JobRow({ job, label }: { job: ComfyJob; label: string }) {
  const mine = job.source === 'sepia'
  const pct = job.progress?.percent
  return (
    <li className={`flex flex-col gap-2 px-4 py-2.5 text-[13px] ${mine ? '' : 'text-mute'}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={`badge ${mine ? (job.status === 'running' ? 'text-st-running' : 'text-ink') : 'text-st-stopped'}`}>
          <span aria-hidden className={`size-1.5 rounded-full ${mine ? (job.status === 'running' ? 'bg-st-running' : 'bg-st-queued') : 'bg-st-stopped'}`} />
          {mine ? 'sepia' : 'чужая'}
        </span>
        {mine && job.runId ? <Link to={`/runs/${job.runId}`} className="min-w-0 truncate underline-offset-4 hover:underline">{label}</Link> : <span className="min-w-0 truncate">{label}</span>}
        {job.createdAt && <span className="num ml-auto text-[12px] text-mute">с {formatClock(job.createdAt)}</span>}
      </div>
      {job.status === 'running' && mine && (
        pct != null ? (
          <div className="flex items-center gap-2">
            <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} className="bar min-w-0 flex-1">
              <div style={{ width: `${pct}%` }} />
            </div>
            <span className="num w-10 text-right text-[12px]">{pct}%</span>
          </div>
        ) : <span className="text-[12px] text-mute">считается — процентов пока нет</span>
      )}
      {job.status === 'running' && !mine && <span className="text-[12px]">идёт — процентов у чужих задач ComfyUI не отдаёт</span>}
    </li>
  )
}

/** «Карта»: что сейчас делает ComfyUI и что стоит за ним в очереди. Снимок делает gate, страница спрашивает его раз в 3 с. */
export function MapPage() {
  const [queue, setQueue] = useState<ComfyQueue | null>(null)
  const [error, setError] = useState<string | null>(null)
  const ex = useExecutor((s) => s.executor)
  const runs = useRuns((s) => s.runs)
  useEffect(() => {
    let alive = true
    const pull = async () => {
      try { const q = await loadQueue(); if (alive) { setQueue(q); setError(null) } } catch (e) { if (alive) setError(errorText(e)) }
    }
    void pull()
    const t = setInterval(() => void pull(), 3000)
    return () => { alive = false; clearInterval(t) }
  }, [])

  const strip = stripOf(ex, Date.now())
  const label = (j: ComfyJob) => {
    if (j.source !== 'sepia') return 'чужая задача ComfyUI'
    const r = runs.find((x) => x.id === j.runId)
    return `${r?.pipelineId ?? 'прогон'} · шаг ${j.seq ?? '?'}`
  }
  const running = queue?.running ?? []
  const pending = queue?.pending ?? []
  const on = queue && (queue.state === 'ready' || queue.state === 'external')

  return (
    <Page title="Карта" note={
      <span className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span className={`badge ${toneText(strip.tone)}`}><span aria-hidden className={`size-1.5 rounded-full ${toneBg(strip.tone)}`} />{strip.word}</span>
        {strip.detail && <span>{strip.detail}</span>}
      </span>
    }>
      {error && <div className="mb-4"><Notice tone="error">{error}</Notice></div>}

      <SectionTitle>Сейчас</SectionTitle>
      <Panel>
        {running.length ? <ul className="rows">{running.map((j) => <JobRow key={j.id} job={j} label={label(j)} />)}</ul>
          : <p className="px-4 py-3 text-[13px] text-mute">{on ? 'ComfyUI свободен.' : queue ? `ComfyUI не работает: ${strip.detail || strip.word}.` : 'Спрашиваю…'}</p>}
      </Panel>

      <SectionTitle aside={<span className="num text-[12px] text-mute">{pending.length}</span>}>Очередь</SectionTitle>
      <Panel>
        {pending.length ? <ul className="rows">{pending.map((j) => <JobRow key={j.id} job={j} label={label(j)} />)}</ul>
          : <p className="px-4 py-3 text-[13px] text-mute">За текущей задачей никого нет.</p>}
      </Panel>
      <p className="mt-4 max-w-[75ch] text-[12px] text-mute">Проценты видны только у задач sepia: ComfyUI присылает их лишь тому, кто поставил задачу. Чужие задачи серые и без кнопок — sepia их не трогает.</p>
    </Page>
  )
}
