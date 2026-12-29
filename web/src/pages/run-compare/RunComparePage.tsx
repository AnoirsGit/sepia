import { useCallback, useEffect, useMemo, useState } from 'react'
import { useParams } from 'react-router'
import type { RunDetail } from '@contract'
import { api, errorText, originalUrl } from '@/shared/api'
import { usePipelines, pipelineById } from '@/entities/pipeline/model/store'
import { isFinished } from '@/entities/run/lib/status'
import { runTitle } from '@/entities/run/lib/summary'
import { buildFiles, defaultSides } from '@/features/compare/lib/files'
import { neighborIndex } from '@/features/compare/lib/keys'
import { loadStars, saveStars, toggleStar, type Stars } from '@/features/compare/lib/stars'
import { openAt } from '@/features/lightbox/model/store'
import { CompareViewer } from '@/features/compare/ui/CompareViewer'
import { BackLink } from '@/widgets/run-view/BackLink'
import { Page } from '@/shared/ui/Page'
import { Notice, Panel } from '@/shared/ui/Panel'
import { IconStar } from '@/shared/ui/icons'
import { countWord } from '@/shared/lib/format'

/** Сравнение по прогону: слева файлы, сверху стороны А и Б (оригинал и варианты). */
export function RunComparePage() {
  const { id = '' } = useParams()
  const [detail, setDetail] = useState<RunDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [index, setIndex] = useState(0)
  const [picked, setPicked] = useState<Record<string, { a: string; b: string }>>({})
  const [stars, setStars] = useState<Stars>(() => loadStars(id))
  const pipelines = usePipelines((s) => s.pipelines)
  const loadPipelines = usePipelines((s) => s.load)
  useEffect(() => { void loadPipelines() }, [loadPipelines])
  useEffect(() => { setStars(loadStars(id)) }, [id])

  useEffect(() => {
    let dead = false
    const tick = () => api.getRun(id).then((d) => { if (!dead) { setDetail(d); setError(null) } }, (e) => { if (!dead) setError(errorText(e)) })
    void tick()
    // Пока прогон идёт, готовые варианты добавляются: перечитываем раз в 3 секунды.
    const t = setInterval(() => { if (!detail || !isFinished(detail.run.status)) void tick() }, 3000)
    return () => { dead = true; clearInterval(t) }
    // detail нужен только чтобы остановить опрос по окончании прогона
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, detail?.run.status])

  const pipeline = detail ? pipelineById(pipelines, detail.run.pipelineId) : undefined
  const files = useMemo(() => (detail ? buildFiles(detail, pipeline, originalUrl) : []), [detail, pipeline])
  const idx = Math.min(index, Math.max(0, files.length - 1))
  const file = files[idx]
  const sides = file ? (picked[file.name] ?? defaultSides(file)) : null

  const onStar = useCallback((variant: string) => {
    if (!file) return
    setStars((s) => { const n = toggleStar(s, file.name, variant); saveStars(id, n); return n })
  }, [file, id])
  const onNav = useCallback((dir: 1 | -1) => setIndex((i) => neighborIndex(Math.min(i, files.length - 1), files.length, dir)), [files.length])

  if (error && !detail) return <Page title="Сравнение"><Notice tone="error">{error}</Notice></Page>
  if (!detail) return <Page><p className="text-mute">Загружаю…</p></Page>
  return (
    <>
    <BackLink to={`/runs/${id}`} label="К прогону" />
    <Page size="full" title="Сравнение" note={runTitle(detail.run, pipeline)}>
      {!file || !sides ? (
        <Panel className="p-6 text-mute">Сравнивать пока нечего: ни один файл ещё не готов. Появится первый результат — появится и сравнение.</Panel>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[13rem_1fr]">
          <ul className="flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-y-auto lg:pb-0" aria-label="Файлы прогона">
            {files.map((f, i) => {
              const orig = f.candidates[0]!
              return (
                <li key={f.name} className="shrink-0 lg:shrink">
                  <button
                    type="button" onClick={() => setIndex(i)} aria-current={i === idx}
                    className="option !w-36 !items-center !gap-2 !p-1.5 lg:!w-full"
                  >
                    {orig.kind === 'video'
                      ? <video src={`${orig.url}#t=0.1`} muted preload="metadata" className="size-12 shrink-0 rounded bg-stage object-cover" />
                      : <img src={orig.url} alt="" className="size-12 shrink-0 rounded bg-stage object-cover" />}
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px]">{f.title}</span>
                      <span className="num flex items-center gap-1 text-[12px] text-mute">{countWord(f.candidates.length - 1, 'вариант', 'варианта', 'вариантов')}{stars[f.name] && <IconStar filled size={12} />}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          <div className="min-w-0">
            <CompareViewer
              candidates={file.candidates} aId={sides.a} bId={sides.b} fileKey={`${id}/${file.name}`}
              onPick={(side, cid) => setPicked((p) => ({ ...p, [file.name]: { ...sides, [side]: cid } }))}
              starred={stars[file.name] ?? null} onStar={onStar} onNav={onNav}
              onFull={() => openAt(files, file.name, sides.b)}
            />
          </div>
        </div>
      )}
    </Page>
    </>
  )
}
