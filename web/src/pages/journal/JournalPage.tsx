import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { Journal } from '@contract'
import { api, errorText } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { FAILURE_TEXT } from '@/entities/run/lib/failure'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { formatDuration, formatShortDate } from '@/shared/lib/format'
import { summaryRows } from './lib/summary'

const PERIODS = [{ days: 1, label: 'сутки' }, { days: 7, label: 'неделя' }, { days: 0, label: 'всё время' }]

/**
 * Журнал (шаг 6): что было с прогонами за период. Сверху — пять чисел урока 06, ниже — упавшие шаги по видам из
 * закрытого списка (с последним случаем, чтобы открыть и прочитать), то, что провалом не стало, и карта по пайплайнам.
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
  const title = (id: string) => pipelineById(pipelines, id)?.title ?? id

  return (
    <Page title="Журнал" note="Что было с прогонами: сколько дошло до конца, что падало и на что ушла карта." aside={
      <div role="group" aria-label="За какой срок" className="seg">
        {PERIODS.map((p) => <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}>{p.label}</button>)}
      </div>
    }>
      {error && <Notice tone="error">{error}</Notice>}
      {!j && !error && <p className="text-mute">Считаю…</p>}
      {j && (
        <>
          <Panel className="rows text-[13px]">
            {summaryRows(j).map((r) => (
              <div key={r.what} className="grid grid-cols-[1fr_auto] items-baseline gap-x-4 px-4 py-2.5 sm:grid-cols-[12rem_7.5rem_1fr]">
                <span>{r.what}</span>
                <span className="num text-[14px] font-medium">{r.value}</span>
                <span className="text-mute max-sm:col-span-2 max-sm:text-[12px]">{r.note}</span>
              </div>
            ))}
          </Panel>

          <SectionTitle>Сбои по видам</SectionTitle>
          {j.failures.length === 0 ? <Notice>Упавших шагов за этот срок нет.</Notice> : (
            <div className="card overflow-x-auto">
              <table className="tbl min-w-[46rem]">
                <thead>
                  <tr><th>Что случилось</th><th>Что делает система</th><th className="n">Шагов</th><th className="n">Прогонов</th><th className="n">Карта</th><th>Последний</th></tr>
                </thead>
                <tbody>
                  {j.failures.map((f) => (
                    <tr key={f.failure}>
                      <td className="text-st-fail">{FAILURE_TEXT[f.failure].title}</td>
                      <td className="text-mute">{FAILURE_TEXT[f.failure].does}</td>
                      <td className="n">{f.steps}</td>
                      <td className="n">{f.runs}</td>
                      <td className="n">{formatDuration(f.gpuSeconds)}</td>
                      <td className="num whitespace-nowrap">
                        <Link to={`/runs/${f.last.runId}`} className="text-accent underline-offset-4 hover:underline" title={f.last.error ?? undefined}>{formatShortDate(f.last.at)}, шаг {f.last.seq}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <SectionTitle>Что случалось, но провалом не стало</SectionTitle>
          <Panel className="rows text-[13px]">
            {[
              ['ComfyUI не отвечал — прогон ждал в очереди, а не падал', j.incidents.comfyDown],
              ['воркер умирал — прогон подобрал другой и продолжил с того же шага', j.incidents.reclaimed],
              ['человек нажал «Стоп» — готовое осталось, отработанное списано', j.incidents.stopped],
              ['дороже лимита — система спросила согласия', j.incidents.overBudget],
            ].map(([what, n]) => (
              <div key={what as string} className="flex justify-between gap-4 px-4 py-2.5"><span>{what}</span><span className="num">{n}</span></div>
            ))}
          </Panel>

          <SectionTitle>Карта по пайплайнам</SectionTitle>
          {j.pipelines.length === 0 ? <Notice>Прогонов за этот срок нет.</Notice> : (
            <div className="card overflow-x-auto">
              <table className="tbl">
                <thead><tr><th>Пайплайн</th><th className="n">Прогонов</th><th className="n">Карта</th></tr></thead>
                <tbody>
                  {j.pipelines.map((p) => <tr key={p.pipelineId}><td>{title(p.pipelineId)}</td><td className="n text-mute">{p.runs}</td><td className="n">{formatDuration(p.gpuSeconds)}</td></tr>)}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Page>
  )
}
