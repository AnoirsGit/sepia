import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import type { Run, RunDetail } from '@contract'
import { api, errorText, originalUrl, stages } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { mediaParam, repeatPath } from '@/entities/pipeline/lib/media'
import { runLeft } from '@/entities/executor/lib/queue'
import { RunStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { runTitle } from '@/entities/run/lib/summary'
import { attemptNumber, isFinished, isPartial } from '@/entities/run/lib/status'
import { FAILURE_ADVICE } from '@/entities/run/lib/failure'
import { dayTitle } from '@/entities/run/lib/rows'
import { ContactSheet } from '@/features/contact-sheet/ui/ContactSheet'
import { buildFiles } from '@/features/compare/lib/files'
import { RunMenu } from '@/widgets/run-gallery/RunMenu'
import { StopButton } from '@/features/stop-run/ui/StopButton'
import { ApprovePanel } from '@/features/approve-run/ui/ApprovePanel'
import { BackLink } from '@/widgets/run-view/BackLink'
import { ConnectionBar } from '@/widgets/run-view/ConnectionBar'
import { EventLog } from '@/widgets/run-view/EventLog'
import { RunRows } from '@/widgets/run-gallery/RunRows'
import { itemLabel } from '@/shared/lib/labels'
import { StepsTable } from '@/widgets/run-view/StepsTable'
import { Page } from '@/shared/ui/Page'
import { Notice, SectionTitle } from '@/shared/ui/Panel'
import { IconDownload } from '@/shared/ui/icons'
import { formatClock, formatDuration, formatShortDate } from '@/shared/lib/format'
import { runSettings } from './lib/settings'

/** «Файл повреждён.» и «файл повреждён» — одинаково: точку ставит сама фраза. */
const plain = (s: string) => s.trim().replace(/\.$/, '')
/** Причина ожидания без «жду очереди»: это уже сказано перед ней. */
const waitWhy = (run: Run) => plain(run.error ?? run.reason ?? 'начнётся, когда дойдёт черёд').replace(/^жду очереди: |в очереди$/, '').trim()

/**
 * Прогон: сверху что это и чем кончилось, сразу результаты, рядом — что с ними сделать. Как он шёл (шаги, попытки,
 * ключи, события) и с какими настройками — ниже и свёрнуто: туда идут, когда что-то не так.
 */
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

  // «Как шёл прогон» из ленты и из причины провала: страница рисуется после ответа сервера, сам браузер уже не прокрутит.
  const loaded = !!detail
  useEffect(() => { if (loaded && loc.hash === '#steps') document.getElementById('steps')?.scrollIntoView() }, [loaded, loc.hash, loc.key])

  // Запасной путь на случай, если поток выключен в stages.ts: прогон обновляется опросом раз в 2 секунды.
  // С шага 4б поток живой, и этот опрос не работает.
  const status = detail?.run.status
  useEffect(() => {
    if (stages.subscribe.live || !status || isFinished(status)) return
    const t = setInterval(() => void refetch(), 2000)
    return () => clearInterval(t)
  }, [status, refetch])

  if (error && !detail) return <Page title="Прогон не открылся"><Notice tone="error">{error}</Notice><p className="mt-4"><Link className="btn" to="/works">Все работы</Link></p></Page>
  if (!detail) return <Page><p className="text-mute">Загружаю прогон…</p></Page>

  const { run } = detail
  const p = pipelineById(pipelines, run.pipelineId)
  const failedStep = detail.steps.find((s) => s.status === 'failed') ?? detail.steps.find((s) => s.status === 'unknown')
  const lost = detail.steps.filter((s) => s.status !== 'succeeded' && s.status !== 'skipped')
  const finished = isFinished(run.status)
  const results = detail.steps.filter((s) => s.result)
  // «Сравнить» есть, когда у прогона по файлам готов хоть один результат: тогда есть что класть рядом с оригиналом.
  // «Лист» — у законченного прогона с вариантами и хотя бы двумя готовыми картинками одного файла.
  const sheetFiles = finished && run.vary ? buildFiles(detail, p, originalUrl).filter((f) => f.candidates.length > 2 && f.candidates[1]!.kind === 'image') : []
  const canCompare = !!p?.each && mediaParam(p)?.name === p.each.param && results.length > 0
  // Прогресс шага живёт до своего события «готов»: после него процент прошлого шага прибавлять нельзя.
  const percent = live && detail.steps.find((s) => s.seq === live.seq)?.status === 'submitted' ? live.progress : null
  const left = run.status === 'running' ? runLeft(run, p, percent) : null
  const done = run.steps ? Math.round(((run.doneSteps + (percent ?? 0) / 100) / run.steps) * 100) : 0
  const reason = plain(run.error ?? failedStep?.error ?? 'причина не записана')
  const day = dayTitle(run.createdAt, Date.now())

  return (
    <>
    <BackLink to="/works" label="Работы" />
    <Page size="full"><div className="pb-24 md:pb-0">
      <ConnectionBar reconnecting={reconnecting} />
      <header className="relative flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="text-[20px] font-medium leading-7 [overflow-wrap:anywhere]">{runTitle(run, p)}</h1>
            <RunStatusBadge status={run.status} />
          </div>
          <p className="mt-1 text-[13px] text-mute">
            {day} в <span className="num">{formatClock(run.createdAt)}</span>
            {run.spentCredits > 0 && <> · карта считала <span className="num">{formatDuration(run.spentCredits)}</span></>}
          </p>
        </div>
        {/* На узком экране «Стоп» уезжает вниз, под большой палец (см. плавающую панель ниже). */}
        <div className="flex flex-wrap items-center gap-2">
          {/* Команду клиента собрал не человек в форме: повторять её с этой страницы нечем. */}
          {finished && !run.command && <Link to={repeatPath(run.id)} className="btn">Повторить с другими настройками</Link>}
          {/* Один файл — сам файл; несколько — архивом. */}
          {results.length > 0 && (
            <a href={results.length === 1 ? results[0]!.result!.url : api.zipUrl(run.id)} download className="btn"><IconDownload />{results.length === 1 ? 'Скачать' : 'Скачать всё'}</a>
          )}
          {canCompare && <Link to={`/runs/${run.id}/compare`} className="btn">Сравнить</Link>}
          {sheetFiles.length > 0 && (
            <button type="button" aria-expanded={sheetOpen} onClick={() => setSheetOpen((v) => !v)} title="Оригинал и все варианты с подписями — одной картинкой, чтобы показать" className="btn">Собрать лист</button>
          )}
          <span className="hidden md:inline"><StopButton run={run} onDone={refetch} /></span>
          {/* На телефоне — в строке с «Работы»: после кнопок «⋯» оставалось бы одно в своём ряду. */}
          <span className="max-md:absolute max-md:-top-12 max-md:right-0"><RunMenu detail={detail} onHidden={() => nav('/works')} /></span>
        </div>
      </header>

      {run.status === 'running' && (
        <div className="mt-5">
          <div className="num mb-2 flex justify-between gap-4 text-[13px]">
            <span>{run.steps > 1 ? `Готово ${run.doneSteps} из ${run.steps}` : percent != null ? `Готово на ${percent}%` : 'Считается'}</span>
            {left != null && <span className="text-mute">{left > 0 ? `ещё ~${formatDuration(left)}` : 'вот-вот'}</span>}
          </div>
          <div role="progressbar" aria-label="Ход прогона" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done} className="bar"><div style={{ width: `${done}%` }} /></div>
        </div>
      )}
      {run.status === 'queued' && (
        <div className="mt-4"><Notice>
          <span className="text-ink">Ждёт в очереди:</span> {waitWhy(run)}. <Link to="/map" className="text-ink underline underline-offset-4">Что делает видеокарта</Link>
        </Notice></div>
      )}
      {run.status === 'waiting_approval' && <div className="mt-4"><ApprovePanel detail={detail} onDone={refetch} /></div>}
      {run.status === 'failed' && (
        <div className="mt-4"><Notice tone="error">
          {isPartial(run) ? <>Готово <span className="num">{run.doneSteps} из {run.steps}</span>, остальное не вышло: {reason}. Готовое осталось.</> : <>Не получилось: {reason}.</>}{' '}
          {failedStep?.failure && FAILURE_ADVICE[failedStep.failure]}{' '}
          <Link to="#steps" className="underline underline-offset-4">Как шёл прогон</Link>
          {!run.command && lost.length > 0 && lost.length < detail.steps.length && <span className="mt-2.5 block"><Link to={repeatPath(run.id, 'failed')} className="btn text-ink">Повторить только неудавшееся</Link></span>}
        </Notice></div>
      )}
      {run.status === 'cancelled' && <div className="mt-4"><Notice>{run.spentCredits > 0 ? <>Остановлено. Карта успела отработать <span className="num">{formatDuration(run.spentCredits)}</span>, готовое осталось.</> : 'Остановлено. Карта на этот прогон не потрачена.'}</Notice></div>}
      {run.status === 'cancelling' && <div className="mt-4"><Notice>Останавливаю: снимаю задачу с карты. Готовое останется.</Notice></div>}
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
            ) : undefined}>Лист для показа</SectionTitle>
            <ContactSheet
              title={`${f.name} · ${p?.title ?? run.pipelineId} · ${formatShortDate(run.createdAt)}`}
              fileName={`лист-${f.name.replace(/\.[a-z0-9]+$/i, '')}.png`}
              items={f.candidates.map((c) => ({ label: c.label, url: c.url, note: c.gpuSeconds != null ? `карта считала ${formatDuration(c.gpuSeconds)}` : undefined }))}
            />
          </section>
        )
      })()}

      <div className="mt-10 flex flex-col gap-4 border-t border-line pt-4">
        <details>
          <summary className="fold py-1 text-[14px] font-medium">Настройки <span className="text-[13px] font-normal text-mute">— с чем запускали</span></summary>
          <dl className="card rows m-0 mt-3 max-w-3xl text-[13px]">
            {runSettings(run, p).map((x) => (
              <div key={x.label} className="grid gap-x-4 px-4 py-2.5 sm:grid-cols-[12rem_1fr]"><dt className="text-mute">{x.label}</dt><dd className="num m-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{x.value}</dd></div>
            ))}
          </dl>
        </details>

        <details id="steps" open={loc.hash === '#steps'}>
          <summary className="fold py-1 text-[14px] font-medium">Как шёл прогон <span className="text-[13px] font-normal text-mute max-sm:hidden">— шаги, ключи, события, попытки</span></summary>
          <p className="num mt-2 text-[13px] text-mute">Попытка {attemptNumber(run)} · списано {formatDuration(run.spentCredits)} из {formatDuration(run.budgetCredits)}</p>
          <div className="mt-4 grid gap-6 lg:grid-cols-[1fr_24rem]">
            <div className="min-w-0">
              <SectionTitle>Шаги</SectionTitle>
              <StepsTable detail={detail} presets={p?.presets} live={live} />
              {canCompare && (
                <div className="mt-4 text-[13px]">
                  <p className="text-mute">Тот же файл в других прогонах:</p>
                  <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
                    {[...new Set(results.filter((s) => s.item != null).map((s) => String(s.item)))].map((n) => (
                      <li key={n}><Link to={`/compare/file/${encodeURIComponent(n)}`} className="underline underline-offset-4">{itemLabel(run.itemNames, n)}</Link></li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
            <div>
              <SectionTitle>События</SectionTitle>
              <EventLog events={detail.events} />
            </div>
          </div>
        </details>
      </div>

      {!finished && (
        <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-bg p-3 [&>span]:flex [&>span]:items-stretch pb-[max(0.75rem,env(safe-area-inset-bottom))] md:hidden">
          <StopButton run={run} onDone={refetch} showLabel className="!min-h-12 w-full !text-[15px]" />
        </div>
      )}
    </div></Page>
    </>
  )
}
