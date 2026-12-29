import { useEffect } from 'react'
import { Link } from 'react-router'
import { needsCard } from '@tasks'
import { usePipelines } from '@/entities/pipeline/model/store'
import { checkText } from '@/entities/pipeline/ui/PipelineCard'
import { Page } from '@/shared/ui/Page'
import { Notice } from '@/shared/ui/Panel'
import { toneBg, toneText } from '@/shared/ui/StateBadge'
import { formatDuration } from '@/shared/lib/format'

export function PipelinesPage() {
  const { pipelines, loaded, error, load } = usePipelines()
  useEffect(() => { void load() }, [load])
  return (
    <Page title="Пайплайны" note="Что умеет каждый, сколько памяти карты ему нужно и всё ли на месте.">
      {error && <Notice tone="error">{error}</Notice>}
      {!loaded && <p className="text-mute">Загружаю…</p>}
      {pipelines.length > 0 && (
        <div className="card rows">
          {pipelines.map((p) => {
            const c = checkText(p)
            return (
              <article key={p.id} className="px-4 py-3.5">
                <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                  <div className="min-w-0 flex-1 basis-80">
                    <h2 className="text-[14px] font-medium">{p.title}</h2>
                    <p className="mt-0.5 max-w-[80ch] text-[13px] text-mute">{p.description}</p>
                  </div>
                  <Link to={`/new?pipeline=${p.id}`} className="btn">Запустить с этим</Link>
                </div>
                <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-[12px] text-mute">
                  <span className={`badge !whitespace-normal ${toneText(c.tone)}`}><span aria-hidden className={`size-1.5 shrink-0 rounded-full ${toneBg(c.tone)}`} />{c.text}</span>
                  <span className="num">{needsCard(p) ? `память карты ${p.vramGb} ГБ` : 'без видеокарты'}</span>
                  {/* Своих замеров у фронта нет (их нет в типе Pipeline), поэтому честно: это оценка из описания. */}
                  <span className="num" title="По описанию, своих замеров пока нет">шаг ~{formatDuration(p.estSeconds)} по описанию</span>
                </div>
                <details className="mt-2 text-[12px]">
                  <summary className="fold py-1 text-mute hover:text-ink">Модели и параметры</summary>
                  <dl className="m-0 mt-1.5 grid gap-x-6 gap-y-1.5 sm:grid-cols-[6rem_1fr]">
                    {p.models.length > 0 && <dt className="text-mute">Модели</dt>}
                    {p.models.length > 0 && <dd className="m-0"><ul className="break-all font-mono">{p.models.map((m) => <li key={m}>{m}</li>)}</ul></dd>}
                    <dt className="text-mute">Параметры</dt>
                    <dd className="m-0 flex flex-wrap gap-x-4 gap-y-1">
                      {p.params.map((x) => (
                        <span key={x.name} className="whitespace-nowrap">
                          {x.label}{x.required && <span className="text-accent">*</span>} <span className="text-mute">{x.type}{p.each?.param === x.name ? ', по шагам' : ''}</span>
                        </span>
                      ))}
                    </dd>
                  </dl>
                </details>
              </article>
            )
          })}
        </div>
      )}
    </Page>
  )
}
