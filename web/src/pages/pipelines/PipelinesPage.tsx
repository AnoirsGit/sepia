import { useEffect } from 'react'
import { Link } from 'react-router'
import { usePipelines } from '@/entities/pipeline/model/store'
import { checkText } from '@/entities/pipeline/ui/PipelineCard'
import { Notice, Panel } from '@/shared/ui/Panel'
import { toneText } from '@/shared/ui/StateBadge'
import { formatDuration } from '@/shared/lib/format'

export function PipelinesPage() {
  const { pipelines, loaded, error, load } = usePipelines()
  useEffect(() => { void load() }, [load])
  return (
    <>
      <h1 className="mb-4 text-lg font-semibold">Пайплайны</h1>
      {error && <Notice tone="error">{error}</Notice>}
      {!loaded && <p className="text-mute">Загружаю…</p>}
      <div className="flex flex-col gap-3">
        {pipelines.map((p) => {
          const c = checkText(p)
          return (
            <Panel key={p.id} className="p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <h2 className="font-semibold">{p.title}</h2>
                  <p className="mt-1 text-mute">{p.description}</p>
                </div>
                <Link to={`/new?pipeline=${p.id}`} className="inline-flex min-h-9 items-center rounded border border-line px-3 py-1.5 font-medium hover:bg-raise">
                  Запустить с этим
                </Link>
              </div>
              <dl className="mt-3 grid gap-x-6 gap-y-1 text-[13px] sm:grid-cols-[auto_1fr]">
                <dt className="text-mute">Проверка</dt>
                <dd className={toneText(c.tone)}>{c.text}</dd>
                <dt className="text-mute">Память карты</dt>
                <dd className="num">{p.vramGb} ГБ</dd>
                {/* Своих замеров у фронта нет (их нет в типе Pipeline), поэтому честно: это оценка из описания. */}
                <dt className="text-mute">Шаг занимает</dt>
                <dd className="num">~{formatDuration(p.estSeconds)} <span className="font-sans text-mute">по описанию, своих замеров пока нет</span></dd>
                <dt className="text-mute">Модели</dt>
                <dd className="break-all font-mono text-[12px] text-mute">{p.models.join(' · ')}</dd>
                <dt className="text-mute">Параметры</dt>
                <dd>
                  {p.params.map((x) => (
                    <span key={x.name} className="mr-3 inline-block whitespace-nowrap">
                      {x.label}{x.required && <span className="text-accent">*</span>} <span className="num text-[12px] text-mute">{x.type}{p.each?.param === x.name ? ' · по шагам' : ''}</span>
                    </span>
                  ))}
                </dd>
              </dl>
            </Panel>
          )
        })}
      </div>
    </>
  )
}
