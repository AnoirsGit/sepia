import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { Journal } from '@contract'
import { api, errorText } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { FAILURE_TEXT } from '@/entities/run/lib/failure'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { countWord, formatDuration, formatShortDate } from '@/shared/lib/format'
import { incidentRows, summaryTiles } from './lib/summary'

const PERIODS = [
  { days: 1, label: 'сутки', empty: 'За сутки' },
  { days: 7, label: 'неделя', empty: 'За неделю' },
  { days: 0, label: 'всё время', empty: 'Пока' },
]

/**
 * Журнал: как прошла неделя у видеокарты. Сверху — четыре числа, ниже — что падало (с последним случаем, чтобы открыть
 * и прочитать), заминки, которые ничего не сломали, и на какие пайплайны ушло время.
 */
export function JournalPage() {
  const [days, setDays] = useState(7)
  const [j, setJ] = useState<Journal | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pipelines = usePipelines((s) => s.pipelines)
  const load = usePipelines((s) => s.load)
  useEffect(() => { void load() }, [load])
  useEffect(() => {
    let dead = false
    setError(null)
    api.journal(days).then((x) => { if (!dead) setJ(x) }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
  }, [days])
  const incidents = j ? incidentRows(j) : []

  return (
    <Page title="Журнал" note="Сколько прогонов дошло до конца, что падало и на что ушло время видеокарты." aside={
      <div role="group" aria-label="За какой срок" className="seg">
        {PERIODS.map((p) => <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}>{p.label}</button>)}
      </div>
    }>
      {error && <Notice tone="error">{error}</Notice>}
      {!j && !error && <p className="text-mute">Считаю…</p>}
      {j && !error && j.runs.total === 0 && (
        <Notice>{PERIODS.find((p) => p.days === days)!.empty} прогонов нет. <Link to="/" className="text-ink underline underline-offset-4">Поставь задание</Link> — здесь появится, сколько оно заняло и чем кончилось.</Notice>
      )}
      {j && !error && j.runs.total > 0 && (
        <>
          <dl className="m-0 grid grid-cols-2 gap-3 lg:grid-cols-4">
            {summaryTiles(j).map((r) => (
              <div key={r.what} className="card p-3 sm:p-4">
                <dt className="text-[13px] text-mute">{r.what}</dt>
                <dd className="m-0">
                  <span className="num mt-1 block text-[20px] font-medium leading-8 sm:text-[22px]">{r.value}</span>
                  <span className="mt-1 block text-[12px] leading-4 text-mute">{r.note}</span>
                </dd>
              </div>
            ))}
          </dl>

          <section className="mt-8">
            <SectionTitle>Что падало</SectionTitle>
            {j.failures.length === 0 ? <Notice>Ничего. Все шаги за этот срок досчитались.</Notice> : (
              <ul className="card rows">
                {j.failures.map((f) => (
                  <li key={f.failure} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3 text-[13px]">
                    <div className="min-w-0 flex-1 basis-80">
                      <p className="text-[14px] font-medium text-st-fail first-letter:uppercase">{FAILURE_TEXT[f.failure].title}</p>
                      <p className="max-w-[80ch] text-mute first-letter:uppercase">{FAILURE_TEXT[f.failure].does}</p>
                    </div>
                    <div className="sm:text-right">
                      <p className="num">
                        {countWord(f.steps, 'шаг', 'шага', 'шагов')}{f.runs !== f.steps && ` в ${countWord(f.runs, 'прогоне', 'прогонах', 'прогонах')}`}
                        {f.gpuSeconds > 0 && ` · карта зря считала ${formatDuration(f.gpuSeconds)}`}
                      </p>
                      <Link to={`/runs/${f.last.runId}#steps`} title={f.last.error ?? undefined} className="num text-mute underline decoration-line-strong underline-offset-4 hover:text-ink">
                        {f.steps > 1 ? 'Открыть последний: ' : 'Открыть: '}{formatShortDate(f.last.at)}, шаг {f.last.seq}
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="mt-8">
            <SectionTitle>Заминки, которые ничего не сломали</SectionTitle>
            {incidents.length === 0 ? <Notice>За этот срок не было.</Notice> : (
              <Panel className="rows text-[13px]">
                {incidents.map((x) => <div key={x.what} className="flex justify-between gap-4 px-4 py-2.5"><span>{x.what}</span><span className="num shrink-0">{x.count}</span></div>)}
              </Panel>
            )}
          </section>

          <section className="mt-8">
            <SectionTitle>На что ушло время видеокарты</SectionTitle>
            <Panel className="rows text-[13px]">
              {j.pipelines.map((p) => (
                <div key={p.pipelineId} className="grid grid-cols-[1fr_auto] items-baseline gap-x-6 px-4 py-2.5 sm:grid-cols-[1fr_8rem_8rem]">
                  <span className="min-w-0 truncate">{pipelineById(pipelines, p.pipelineId)?.title ?? p.pipelineId}</span>
                  <span className="num text-mute max-sm:order-last sm:text-right">{countWord(p.runs, 'прогон', 'прогона', 'прогонов')}</span>
                  <span className="num text-right font-medium max-sm:row-span-2">{formatDuration(p.gpuSeconds)}</span>
                </div>
              ))}
            </Panel>
          </section>
        </>
      )}
    </Page>
  )
}
