import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import type { RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { repeatPath } from '@/entities/pipeline/lib/media'
import { RunStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { runTitle } from '@/entities/run/lib/summary'
import { attemptNumber, isFinished, isPartial } from '@/entities/run/lib/status'
import { stages } from '@/shared/api'
import { ContactSheet } from '@/features/contact-sheet/ui/ContactSheet'
import { buildFiles } from '@/features/compare/lib/files'
import { formatShortDate } from '@/shared/lib/format'
import { originalUrl } from '@/shared/api'
import { RunMenu } from '@/widgets/run-gallery/RunMenu'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { ApprovePanel } from '@/features/approve-run/ui/ApprovePanel'
import { ConnectionBar } from '@/widgets/run-view/ConnectionBar'
import { EventLog } from '@/widgets/run-view/EventLog'
import { RunRows } from '@/widgets/run-gallery/RunRows'
import { itemLabel } from '@/shared/lib/labels'
import { StepsTable } from '@/widgets/run-view/StepsTable'
import { Page } from '@/shared/ui/Page'
import { Notice, SectionTitle } from '@/shared/ui/Panel'
import { formatClock, formatDuration } from '@/shared/lib/format'

export function RunDetailPage() {
  const { id = '' } = useParams()
  const loc = useLocation()
  const nav = useNavigate()
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const pipelines = usePipelines((s) => s.pipelines)
  const load = usePipelines((s) => s.load)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [sheetFile, setSheetFile] = useState<string | null>(null)
  const [reconnecting, setReconnecting] = useState(false)
  const [live, setLive] = useState<{ seq: number; progress: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => { void load() }, [load])

  const refetch = useCallback(async () => {
    try { setDetail(await api.getRun(id)); setError(null) } catch (e) { setError(errorText(e)) }
  }, [id])

  // Первая загрузка, затем поток: каждое событие говорит «что-то изменилось» — перечитываем прогон
  // (не чаще раза в 150 мс). Поток после обрыва догоняет с последнего номера, поэтому пропусков нет.
  useEffect(() => {
    let off: (() => void) | undefined
    let dead = false
    api.getRun(id).then((d) => {
      if (dead) return
      setDetail(d)
      const last = d.events.at(-1)?.id ?? 0
      off = api.subscribe(id, last, (e) => {
        // Прогресс шага приходит только живьём — держим его отдельно; остальное означает «перечитай прогон».
        if (e.type === 'step.progress') { setLive({ seq: Number(e.payload.seq), progress: Number(e.payload.progress) || 0 }); return }
        clearTimeout(timer.current)
        timer.current = setTimeout(() => void refetch(), 150)
      }, (st) => setReconnecting(st === 'reconnecting'))
    }, (e) => !dead && setError(errorText(e)))
    return () => { dead = true; off?.(); clearTimeout(timer.current) }
  }, [id, refetch])

  // Запасной путь на случай, если поток выключен в stages.ts: прогон обновляется опросом раз в 2 секунды.
  // С шага 4б поток живой, и этот опрос не работает.
  const status = detail?.run.status
  useEffect(() => {
    if (stages.subscribe.live || !status || isFinished(status)) return
    const t = setInterval(() => void refetch(), 2000)
    return () => clearInterval(t)
  }, [status, refetch])

  if (error && !detail) return <Page><Notice tone="error">{error}</Notice><p className="mt-4"><Link className="btn" to="/">К ленте</Link></p></Page>
  if (!detail) return <Page><p className="text-mute">Загружаю…</p></Page>

  const { run } = detail
  const p = pipelineById(pipelines, run.pipelineId)
  const failedStep = detail.steps.find((s) => s.status === 'failed')
  const stopped = run.status === 'cancelled'
  // «Сравнить» есть, когда у прогона по файлам готов хоть один результат: тогда есть что класть рядом с оригиналом.
  // «Лист» — у законченного прогона с вариантами и хотя бы двумя готовыми картинками одного файла.
  const sheetFiles = detail && isFinished(detail.run.status) && detail.run.vary ? buildFiles(detail, p, originalUrl).filter((f) => f.candidates.length > 2 && f.candidates[1]!.kind === 'image') : []
  const eachParam = p?.each ? p.params.find((x) => x.name === p.each!.param) : undefined
  const canCompare = (eachParam?.type === 'image' || eachParam?.type === 'video') && detail.steps.some((s) => s.result)

  return (
    <Page size="full"><div className="pb-24 md:pb-0">
      <p className="mb-2 md:hidden"><Link to="/" className="text-[13px] text-mute hover:text-ink">← Лента</Link></p>
      <ConnectionBar reconnecting={reconnecting} />
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-[20px] font-medium leading-7 [overflow-wrap:anywhere]">{runTitle(run, p)}</h1>
            <RunStatusBadge status={run.status} />
          </div>
          <p className="mt-1 text-[13px] text-mute">
            поставлен <span className="num">{formatClock(run.createdAt)}</span> · попытка <span className="num">{attemptNumber(run)}</span> · потрачено{' '}
            <span className="num">{formatDuration(run.spentCredits)}</span> из <span className="num">{formatDuration(run.budgetCredits)}</span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* На узком экране «Стоп» уезжает вниз, под большой палец (см. плавающую панель ниже). */}
          {sheetFiles.length > 0 && (
            <button type="button" aria-pressed={sheetOpen} onClick={() => setSheetOpen((v) => !v)} className="btn">Лист</button>
          )}
          {canCompare && (
            <Link to={`/runs/${run.id}/compare`} className="btn btn-primary">Сравнить</Link>
          )}
          {isFinished(run.status) && (
            <Link to={repeatPath(p, run.id)} className="btn">Повторить с другими настройками</Link>
          )}
          <span className="hidden md:inline"><StopButton run={run} onDone={refetch} /></span>
          <RunMenu detail={detail} onHidden={() => nav('/')} />
        </div>
      </header>

      {run.status === 'waiting_approval' && <div className="mt-4"><ApprovePanel detail={detail} onDone={refetch} /></div>}
      {isPartial(run) && <div className="mt-4"><Notice><span className="text-st-cancelling">Готово частично:</span> <span className="num">{run.doneSteps} из {run.steps}</span>. Упавшие шаги стоят первыми в списке; готовые остались и заново не пойдут.</Notice></div>}
      {run.status === 'failed' && <div className="mt-4"><Notice tone="error">Прогон упал: {run.error ?? failedStep?.error ?? 'причина не записана'}. Готовые шаги остались, заново они не пойдут.</Notice></div>}
      {stopped && <div className="mt-4"><Notice>{run.spentCredits > 0 ? <>Остановлено. Карта всё равно отработала <span className="num">{formatDuration(run.spentCredits)}</span> — это время списано.</> : 'Остановлено. Карта на этот прогон не потрачена.'}</Notice></div>}
      {run.status === 'cancelling' && <div className="mt-4"><Notice>Останавливаю: гашу задачу у карты, а не только перестаю ставить новые шаги.</Notice></div>}
      {error && <div className="mt-4"><Notice tone="error">{error}</Notice></div>}

      <div className="mt-6"><RunRows detail={detail} pipeline={p} size="page" /></div>

      {sheetOpen && sheetFiles.length > 0 && (() => {
        const f = sheetFiles.find((x) => x.name === sheetFile) ?? sheetFiles[0]!
        return (
          <section className="mt-4" aria-label="Лист для показа">
            <SectionTitle aside={sheetFiles.length > 1 ? (
              <select value={f.name} onChange={(e) => setSheetFile(e.target.value)} aria-label="Файл для листа" className="field !w-auto">
                {sheetFiles.map((x) => <option key={x.name}>{x.name}</option>)}
              </select>
            ) : undefined}>Лист</SectionTitle>
            <ContactSheet
              title={`${f.name} · ${p?.title ?? run.pipelineId} · ${formatShortDate(run.createdAt)}`}
              fileName={`лист-${f.name.replace(/\.[a-z0-9]+$/i, '')}.png`}
              items={f.candidates.map((c) => ({ label: c.label, url: c.url, note: c.gpuSeconds != null ? `карта считала ${formatDuration(c.gpuSeconds)}` : undefined }))}
            />
          </section>
        )
      })()}

      <details id="steps" open={loc.hash === '#steps'} className="mt-10 border-t border-line pt-4">
        <summary className="fold py-1 text-[14px] font-medium">Как шёл прогон <span className="text-[13px] font-normal text-mute">— шаги, ключи, события, попытки</span></summary>
      <div className="mt-4 grid gap-6 lg:grid-cols-[1fr_24rem]">
        <div className="min-w-0">
          <SectionTitle>Шаги</SectionTitle>
          <StepsTable detail={detail} presets={p?.presets} live={live} />
          {canCompare && (
            <ul className="mt-4 flex flex-col gap-1 text-[13px]" aria-label="Все результаты файла">
              {[...new Set(detail.steps.filter((s) => s.result && s.item != null).map((s) => String(s.item)))].map((n) => (
                <li key={n}><Link to={`/compare/file/${encodeURIComponent(n)}`} className="text-accent underline-offset-2 hover:underline">все результаты этого файла: {itemLabel(run.itemNames, n)}</Link></li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <SectionTitle>События</SectionTitle>
          <EventLog events={detail.events} />
        </div>
      </div>

      </details>

      {!isFinished(run.status) && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
          <StopButton run={run} onDone={refetch} showLabel className="!min-h-12 w-full !text-[15px]" />
        </div>
      )}
    </div></Page>
  )
}
