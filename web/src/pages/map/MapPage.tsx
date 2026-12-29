import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { ComfyJob, Run } from '@contract'
import { useRuns } from '@/entities/run/model/store'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { loadQueue, useExecutor } from '@/entities/executor/model/store'
import { loadAllRuns, useQueue } from '@/entities/executor/model/useQueue'
import { startText } from '@/entities/executor/lib/queue'
import { deviceName } from '@/entities/executor/lib/strip'
import { ActiveRow, AskingRow, CALM_STOP, ForeignRow, NextRow, UnlistedRow } from '@/entities/executor/ui/QueueRows'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { CardControls } from '@/widgets/gpu-strip/CardControls'
import { MemoryBar } from '@/widgets/gpu-strip/MemoryBar'
import { useCard } from '@/widgets/gpu-strip/useCard'
import { errorText } from '@/shared/api'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { toneBg } from '@/shared/ui/StateBadge'
import { TechDetails } from './ui/TechDetails'

/**
 * «Видеокарта»: ответы сверху вниз — жива ли карта, что делает, что дальше и когда. Очередь берём полным списком
 * прогонов, а не из ленты: в ленте только последние, а первым в очереди стоит самый старый.
 */
export function MapPage() {
  const card = useCard()
  const [error, setError] = useState<string | null>(null)
  const pipelines = usePipelines((s) => s.pipelines)
  const pull = useCallback(async () => {
    try { await Promise.all([loadQueue(), loadAllRuns()]); setError(null) } catch (e) { setError(errorText(e)) }
  }, [])
  useEffect(() => {
    void pull()
    const t = setInterval(() => void pull(), 3000)
    return () => clearInterval(t)
  }, [pull])

  const { runs, now, active, next, asking, foreign, unlisted, freeAt, atLeast, why, cause } = useQueue(true)
  const comfy = useExecutor((s) => s.queue)
  // Карта свободна, а заданий никто не берёт: «новое начнётся сразу» было бы неправдой.
  const idleHelp = cause?.id === 'unclaimed' ? `${cause.title}. ${cause.text}` : null
  const pipe = (r: Run) => pipelineById(pipelines, r.pipelineId)
  const label = (j: ComfyJob) => {
    if (j.source !== 'sepia') return 'задача ComfyUI'
    const r = runs.find((x) => x.id === j.runId)
    return `${r?.pipelineId ?? 'прогон'} · шаг ${j.seq ?? '?'}`
  }
  const idle = active.length + foreign.running.length + unlisted.length === 0
  const changed = () => { void pull(); void useRuns.getState().refresh() }
  const stop = (r: Run, className = '') => <StopButton run={r} onDone={changed} className={className} />

  return (
    <Page title="Видеокарта" note={deviceName(card.gpu?.device ?? null) ?? 'Одна на все задания: считает их по очереди.'}>
      <Panel className="grid items-center gap-x-10 gap-y-5 p-5 md:grid-cols-[minmax(0,1fr)_20rem] md:p-6">
        <div className="min-w-0">
          <p className="flex items-center gap-3 text-[24px] font-medium leading-8">
            <span aria-hidden className={`size-3 shrink-0 rounded-full ${toneBg(card.strip.tone)} ${card.strip.pulse ? 'animate-pulse' : ''}`} />
            <span className="num first-letter:uppercase">{card.strip.word}</span>
          </p>
          <p className="mt-1.5 max-w-[60ch] break-words text-[14px] text-mute">{idleHelp ?? card.help}</p>
        </div>
        <div className="flex flex-col gap-4">
          {card.memory && <MemoryBar memory={card.memory} />}
          <CardControls />
        </div>
      </Panel>
      {error && <div className="mt-4"><Notice tone="error">Очередь не обновилась: {error}</Notice></div>}

      <SectionTitle>Сейчас</SectionTitle>
      <Panel>
        {idle ? (
          <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-[13px] text-mute">
            <span>Ничего не считается.</span>
            {next.length === 0 && <Link to="/" className="btn">Поставить задание</Link>}
          </div>
        ) : (
          <ul className="rows">
            {active.map((a) => <ActiveRow key={a.run.id} item={a} pipeline={pipe(a.run)} action={stop(a.run)} />)}
            {unlisted.map((j) => <UnlistedRow key={j.id} job={j} />)}
            {foreign.running.map((j) => <ForeignRow key={j.id} job={j} />)}
          </ul>
        )}
      </Panel>

      <SectionTitle aside={next.length > 0 ? <span className="num text-[13px] text-mute">{next.length}</span> : undefined}>Дальше</SectionTitle>
      <Panel>
        {next.length + foreign.pending.length > 0 ? (
          <ol className="rows">
            {foreign.pending.map((j) => <ForeignRow key={j.id} job={j} />)}
            {next.map((n) => <NextRow key={n.run.id} item={n} pipeline={pipe(n.run)} atLeast={atLeast} now={now} action={stop(n.run, CALM_STOP)} />)}
          </ol>
        ) : <p className="px-4 py-3.5 text-[13px] text-mute">В очереди пусто.</p>}
      </Panel>
      {(!idle || next.length > 0) && !idleHelp && (
        <p className="mt-2.5 max-w-[80ch] text-[13px] text-mute">
          {freeAt != null && <>Новое задание начнётся <span className="num">{startText(freeAt, atLeast, now)}</span>. </>}
          {why ? `Точнее не скажу: ${why}.` : 'Время примерное: по готовым шагам, а пока их нет — по описанию пайплайна.'}
        </p>
      )}

      {asking.length > 0 && (
        <>
          <SectionTitle>Ждут твоего ответа</SectionTitle>
          <Panel><ul className="rows">{asking.map((r) => <AskingRow key={r.id} run={r} pipeline={pipe(r)} />)}</ul></Panel>
        </>
      )}

      <TechDetails ex={card.ex} gpu={card.gpu} queue={comfy} label={label} />
    </Page>
  )
}
