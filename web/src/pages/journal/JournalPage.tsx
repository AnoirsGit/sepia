import { useEffect, useState } from 'react'
import { Link } from 'react-router'
import type { Journal } from '@contract'
import { api, errorText } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { FAILURE_TEXT } from '@/entities/run/lib/failure'
import { Notice, Panel, SectionTitle } from '@/shared/ui/Panel'
import { formatDuration, formatShortDate } from '@/shared/lib/format'
import { summaryRows } from './lib/summary'

const PERIODS = [{ days: 1, label: 'сутки' }, { days: 7, label: 'неделя' }, { days: 0, label: 'всё время' }]
const th = 'px-3 py-2 font-semibold'
const td = 'px-3 py-2 align-top'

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
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Журнал</h1>
        <div role="group" aria-label="За какой срок" className="flex gap-1">
          {PERIODS.map((p) => (
            <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}
              className={`min-h-9 cursor-pointer rounded-md border px-3 text-[13px] ${days === p.days ? 'border-accent text-ink' : 'border-line text-mute hover:text-ink'}`}>
              {p.label}
            </button>
          ))}
        </div>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
      {!j && !error && <p className="text-mute">Считаю…</p>}
      {j && (
        <>
          <Panel className="divide-y divide-line">
            {summaryRows(j).map((r) => (
              <div key={r.what} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[12rem_7rem_1fr]">
                <span className="text-mute">{r.what}</span>
                <span className="num font-semibold">{r.value}</span>
                <span className="text-[13px] text-mute">{r.note}</span>
              </div>
            ))}
          </Panel>

          <SectionTitle>Сбои по видам</SectionTitle>
          {j.failures.length === 0 ? <Notice>Упавших шагов за этот срок нет.</Notice> : (
            <div className="overflow-x-auto rounded-md border border-line bg-panel">
              <table className="w-full min-w-[44rem] text-left">
                <thead className="text-[11px] uppercase tracking-widest text-mute">
                  <tr className="border-b border-line"><th className={th}>Что случилось</th><th className={th}>Что делает система</th><th className={th}>Шагов</th><th className={th}>Прогонов</th><th className={th}>Карта</th><th className={th}>Последний</th></tr>
                </thead>
                <tbody>
                  {j.failures.map((f) => (
                    <tr key={f.failure} className="border-b border-line last:border-0">
                      <td className={`${td} font-medium text-st-fail`}>{FAILURE_TEXT[f.failure].title}</td>
                      <td className={`${td} text-[13px] text-mute`}>{FAILURE_TEXT[f.failure].does}</td>
                      <td className={`${td} num`}>{f.steps}</td>
                      <td className={`${td} num`}>{f.runs}</td>
                      <td className={`${td} num`}>{formatDuration(f.gpuSeconds)}</td>
                      <td className={`${td} whitespace-nowrap text-[13px]`}>
                        <Link to={`/runs/${f.last.runId}`} className="underline hover:text-ink" title={f.last.error ?? undefined}>{formatShortDate(f.last.at)}, шаг {f.last.seq}</Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <SectionTitle>Что случалось, но провалом не стало</SectionTitle>
          <Panel className="divide-y divide-line">
            {[
              ['ComfyUI не отвечал — прогон ждал в очереди, а не падал', j.incidents.comfyDown],
              ['воркер умирал — прогон подобрал другой и продолжил с того же шага', j.incidents.reclaimed],
              ['человек нажал «Стоп» — готовое осталось, отработанное списано', j.incidents.stopped],
              ['дороже лимита — система спросила согласия', j.incidents.overBudget],
            ].map(([what, n]) => (
              <div key={what as string} className="flex justify-between gap-4 px-4 py-2"><span className="text-mute">{what}</span><span className="num">{n}</span></div>
            ))}
          </Panel>

          <SectionTitle>Карта по пайплайнам</SectionTitle>
          {j.pipelines.length === 0 ? <Notice>Прогонов за этот срок нет.</Notice> : (
            <Panel className="divide-y divide-line">
              {j.pipelines.map((p) => (
                <div key={p.pipelineId} className="grid grid-cols-[1fr_auto_auto] gap-4 px-4 py-2">
                  <span>{title(p.pipelineId)}</span>
                  <span className="num text-mute">{p.runs} пр.</span>
                  <span className="num w-24 text-right">{formatDuration(p.gpuSeconds)}</span>
                </div>
              ))}
            </Panel>
          )}
        </>
      )}
    </>
  )
}
