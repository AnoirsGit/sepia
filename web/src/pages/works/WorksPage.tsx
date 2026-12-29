import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Step, TaskId } from '@contract'
import { TASK_LABELS } from '@tasks'
import { useComfy } from '@/entities/comfy/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { comfyWorks, countWorks, filterWorks, readFilter, reuseWorks, worksOf, worksPath, type Work } from '@/entities/run/lib/works'
import { HISTORY_LIMIT, useHistory, withFeed } from '@/entities/run/model/history'
import { setStar, useRuns } from '@/entities/run/model/store'
import { useTasks } from '@/entities/task/model/store'
import { useLightbox } from '@/features/lightbox/model/store'
import { api, isDemo, originalUrl } from '@/shared/api'
import { IconMinus, IconPlus, IconSearch } from '@/shared/ui/icons'
import { Page } from '@/shared/ui/Page'
import { Notice } from '@/shared/ui/Panel'
import { viewerOf } from './lib/viewer'
import { ChosenBar } from './ui/ChosenBar'
import { SIZES, WorksGrid, WorksSkeleton } from './ui/WorksGrid'
import { WorksNav } from './ui/WorksNav'

/**
 * Превью плитки: самое крупное, что умеет сервер (обычные 160 точек в ряду высотой 200 — мыло). У
 * подделки превью нет — там сам файл; ролик без превью покажет свой первый кадр.
 */
function thumbOf(r: NonNullable<Step['result']>): string | null {
  if (r.kind !== 'image' && r.kind !== 'video') return null
  if (isDemo || !r.path) return r.kind === 'image' ? r.url : null
  return api.fsThumbUrl(r.root ?? 'outputs', r.path, 320)
}

const SIZE_KEY = 'sepia.works.size'
function loadSize(): number {
  try { const i = SIZES.indexOf(Number(localStorage.getItem(SIZE_KEY))); return i < 0 ? SIZES.indexOf(200) : i } catch { return SIZES.indexOf(200) }
}

/** Все работы: лента и история одним списком. Лента перечитывается сама, поэтому список держим на старых объектах. */
function useWorks() {
  const { list, loaded, error, load } = useHistory()
  const feed = useRuns((s) => s.feed)
  const feedReady = useRuns((s) => s.loaded)
  const feedError = useRuns((s) => s.error)
  const { pipelines, loaded: pipelinesReady } = usePipelines()
  // Историю читаем заново при входе и с каждым новым прогоном: лента короткая, и без этого между ней и давно прочитанной
  // историей терялись бы прогоны.
  const newest = feed[0]?.run.id
  useEffect(() => { if (feedReady) void load() }, [feedReady, newest, load])
  const prev = useRef<Work[]>([])
  const works = useMemo(() => (prev.current = reuseWorks(prev.current, worksOf(withFeed(list, feed), pipelines, thumbOf))), [list, feed, pipelines])
  return { works, ready: loaded && feedReady && pipelinesReady, feedError, historyError: error, retry: load, cut: list.length >= HISTORY_LIMIT }
}

const Empty = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="flex flex-col items-center gap-4 rounded-2xl border border-dashed border-line-strong px-6 py-20 text-center">
    <p className="max-w-md text-[15px]">{title}</p>
    {children}
  </div>
)

/** «Работы»: всё готовое картинками — найти то, что уже делал, посмотреть, скачать, отправить дальше. */
export function WorksPage() {
  const [params] = useSearchParams()
  const filter = useMemo(() => readFilter(params), [params])
  const { works, ready, feedError, historyError, retry, cut } = useWorks()
  const comfy = useComfy()
  const { tasks, load: loadTasks } = useTasks()
  const pipelines = usePipelines((s) => s.pipelines)
  const [query, setQuery] = useState('')
  const [size, setSize] = useState(loadSize)
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set())
  const [folder, setFolder] = useState<string | null>(null)
  const isComfy = filter.show === 'comfy'

  useEffect(() => { void loadTasks() }, [loadTasks])
  // Папку ComfyUI читаем, только когда её попросили: остальным фильтрам эти файлы не нужны.
  useEffect(() => { if (isComfy) void useComfy.getState().load() }, [isComfy])
  useEffect(() => { if (cut) api.listOutputDirs().then((d) => setFolder(d.root), () => {}) }, [cut])

  // Выбрали другой фильтр в колонке — смотрим его сначала. При входе на страницу место не трогаем: «назад» его помнит.
  const path = worksPath(filter), seen = useRef(path)
  useEffect(() => { if (seen.current !== path) { seen.current = path; window.scrollTo(0, 0) } }, [path])

  const fromComfy = useMemo(() => comfyWorks(comfy.batches), [comfy.batches])
  const source = isComfy ? fromComfy : works
  const shown = useMemo(() => filterWorks(source, filter, query), [source, filter, query])
  const count = useMemo(() => countWorks(works), [works])
  const labels = useMemo(() => {
    const known = tasks.map((t) => ({ id: t.id, label: t.label }))
    // Пайплайн убрали с диска — в каталоге его задачи нет, а работы остались.
    const gone = (Object.keys(count.tasks) as TaskId[]).filter((id) => !known.some((t) => t.id === id)).map((id) => ({ id, label: TASK_LABELS[id] }))
    return [...known, ...gone]
  }, [tasks, count])
  // Задача уже названа фильтром — под каждой плиткой её не повторяем; «Другое» рядом с именем пайплайна — просто шум.
  const taskLabel = useCallback((w: Work) => (!w.task || filter.task || (w.task === 'other' && w.how) ? '' : labels.find((t) => t.id === w.task)?.label ?? ''), [labels, filter.task])

  // Выбранное не зависит от фильтра: можно взять одну работу из «Стиля», другую из «Апскейла».
  const chosen = useMemo(() => (ids.size ? [...works, ...fromComfy].filter((w) => ids.has(w.id)) : []), [ids, works, fromComfy])
  const onChoose = useCallback((w: Work) => setIds((s) => { const n = new Set(s); if (!n.delete(w.id)) n.add(w.id); return n }), [])
  const clear = useCallback(() => setIds(new Set()), [])
  const any = chosen.length > 0

  const onStar = useCallback((w: Work) => { if (w.runId && w.seq !== null) void setStar(w.runId, w.seq, !w.starred) }, [])
  const onOpen = useCallback((w: Work) => {
    const details = withFeed(useHistory.getState().list, useRuns.getState().feed)
    const { files, pos } = viewerOf(w, shown, details, usePipelines.getState().pipelines, originalUrl)
    useLightbox.getState().open(files, pos)
  }, [shown])
  const resize = (step: number) => {
    const next = Math.max(0, Math.min(SIZES.length - 1, size + step))
    setSize(next)
    try { localStorage.setItem(SIZE_KEY, String(SIZES[next])) } catch { /* без хранилища размер живёт до перезагрузки */ }
  }

  const height = SIZES[size]!
  const loading = isComfy ? !comfy.loaded : !ready
  const showAll = <Link to="/works" onClick={() => setQuery('')} className="btn btn-lg">Показать всё</Link>
  return (
    <Page size="full">
      <div className={`grid gap-x-8 gap-y-4 md:grid-cols-[220px_minmax(0,1fr)] ${any ? 'pb-48 md:pb-28' : ''}`}>
        <aside className="min-w-0 md:sticky md:top-[4.75rem] md:max-h-[calc(100dvh-5.5rem)] md:self-start md:overflow-y-auto">
          <h1 className="mb-3 text-[20px] font-medium leading-7 md:mb-4 md:px-2.5 md:leading-9">Работы</h1>
          <WorksNav filter={filter} count={ready ? count : null} tasks={labels.filter((t) => count.tasks[t.id])} comfy={comfy.loaded && comfy.available ? `${fromComfy.length}${comfy.next ? '+' : ''}` : ''} />
        </aside>
        <div className="min-w-0">
          <div className="mb-5 flex items-center gap-2">
            <label className="relative min-w-0 flex-1 sm:max-w-sm">
              <span className="sr-only">Найти работу</span>
              <span className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-mute"><IconSearch /></span>
              <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={isComfy ? 'Имя файла или папка' : 'Имя файла или слова из подсказки'} className="field !pl-8.5" />
            </label>
            <div role="group" aria-label="Размер картинок" className="ml-auto flex gap-1">
              <button type="button" onClick={() => resize(-1)} disabled={size === 0} aria-label="Мельче" title="Мельче" className="btn btn-icon"><IconMinus /></button>
              <button type="button" onClick={() => resize(1)} disabled={size === SIZES.length - 1} aria-label="Крупнее" title="Крупнее" className="btn btn-icon"><IconPlus /></button>
            </div>
          </div>

          <div className="mb-4 flex flex-col gap-2 empty:hidden">
            {!isComfy && feedError && <Notice tone="error">{feedError} Пробую снова сам.</Notice>}
            {!isComfy && historyError && historyError !== feedError && <Notice tone="error">Старые работы не прочитались: {historyError} <button type="button" onClick={() => void retry()} className="cursor-pointer underline">Попробовать ещё раз</button></Notice>}
            {isComfy && comfy.error && <Notice tone="error">{comfy.error} <button type="button" onClick={() => void comfy.load()} className="cursor-pointer underline">Попробовать ещё раз</button></Notice>}
          </div>

          {loading ? <WorksSkeleton height={height} />
            : shown.length > 0 ? <WorksGrid key={path} works={shown} height={height} taskLabel={taskLabel} chosen={ids} onOpen={onOpen} onChoose={onChoose} onStar={onStar} />
            : query.trim() ? <Empty title={`По словам «${query.trim()}» ничего не нашлось.`}>{showAll}</Empty>
            : isComfy ? (!comfy.error && <Empty title={comfy.available ? 'В папке ComfyUI пока нет файлов, кроме результатов самой sepia.' : 'Папка с файлами ComfyUI на этом компьютере не настроена.'}>{showAll}</Empty>)
            : works.length === 0 ? (!feedError && !historyError && <Empty title="Здесь появится всё готовое."><Link to="/" className="btn btn-lg">Создать</Link></Empty>)
            : filter.show === 'starred' ? <Empty title="Отмеченных пока нет: нажми звезду на лучшей картинке.">{showAll}</Empty>
            : <Empty title="Таких работ нет.">{showAll}</Empty>}

          {isComfy && comfy.next && <button type="button" disabled={comfy.busy} onClick={() => void comfy.more()} className="btn mt-6">{comfy.busy ? 'Читаю…' : 'Показать ещё'}</button>}
          {!isComfy && !loading && cut && (
            <p className="mt-8 max-w-prose text-[13px] text-mute">Показаны последние {HISTORY_LIMIT} прогонов. Более ранние картинки никуда не делись: они лежат в папке результатов{folder ? <> — <span className="font-mono text-[12px]">{folder}</span></> : ' на диске'}.</p>
          )}
        </div>
      </div>
      {any && <ChosenBar chosen={chosen} tasks={tasks} pipelines={pipelines} onStar={(list, on) => { for (const w of list) if (w.starred !== on) void setStar(w.runId!, w.seq!, on) }} onClear={clear} />}
    </Page>
  )
}
