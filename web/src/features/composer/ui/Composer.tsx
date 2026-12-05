import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Upload } from '@contract'
import { choiceOf, MODEL_PARAM } from '@tasks'
import { api, errorText, originalUrl } from '@/shared/api'
import { launchRun, overBudget } from '@/features/approve-run/lib/launch'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useTasks } from '@/entities/task/model/store'
import { offerFor } from '@/entities/task/lib/offer'
import { countWord, formatDuration } from '@/shared/lib/format'
import { IconUpload } from '@/shared/ui/icons'
import { Notice } from '@/shared/ui/Panel'
import { selectPreset, setPresetVary, stepsFormula, missingFields, rememberSave, type Draft } from '@/features/new-run/model/request'
import { useQuotes } from '@/features/new-run/model/useQuote'
import { carryVariant } from '@/features/new-run/model/variants'
import { ALL, useLoras } from '@/features/new-run/model/useLoras'
import { ParamFieldList } from '@/features/new-run/ui/ParamFieldList'
import { SaveBlock } from '@/features/new-run/ui/SaveBlock'
import { TaskPicker } from '@/features/task-pick/ui/TaskPicker'
import { fitPick, pickOfRun, primaryTarget, type TaskPick } from '@/features/task-pick/model/pick'
import { requestsFor, withTarget } from '../model/compare'
import { PcFilesPicker } from '@/features/pc-files/ui/PcFilesPicker'
import { mergePicked, uploadOfFile } from '@/features/fs-browser/model/paths'
import { parsePc } from '@/entities/comfy/lib/feed'
import { accepts, draftFromRun, loadLast, mediaParam, needsStyle, pickedStyles, rememberLast, withUploads } from '../model/composer'

const big = 'min-h-11 cursor-pointer rounded-lg border px-4 py-2 text-[15px] font-medium transition'
const idle = 'border-line bg-panel text-ink hover:bg-raise'
const on = 'border-accent bg-accent-soft text-accent'

/**
 * Полоса постановки сверху ленты: кинул файлы → видишь миниатюры → «Что сделать» (задача) и «Модель» → «Запустить».
 * Стиль — чипами; сид, сила LoRA, размер, папка и имя — в «Настройках» со значениями по умолчанию.
 */
export function Composer({ onCreated }: { onCreated: () => void }) {
  const pipelines = usePipelines((s) => s.pipelines)
  const { tasks, load: loadTasks } = useTasks()
  useEffect(() => { void loadTasks() }, [loadTasks])
  const [params, setParams] = useSearchParams()
  const [uploads, setUploads] = useState<Upload[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [rawPick, setPick] = useState<TaskPick | null>(null)
  const [compare, setCompare] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [fine, setFine] = useState(false)
  const [sending, setSending] = useState(false)
  const loraList = useLoras(ALL).list
  const input = useRef<HTMLInputElement>(null)

  const kind = uploads[0]?.kind ?? null
  // Что можно сделать с этими файлами: задачи и модели, чей пайплайн их примет. Выбор сверяется с этим списком.
  const offer = useMemo(() => (kind ? offerFor(tasks, pipelines, kind, uploads.length) : []), [tasks, pipelines, kind, uploads.length])
  const pick = fitPick(offer, rawPick)
  const task = offer.find((t) => t.id === pick?.task)
  const target = task && pick ? primaryTarget(task, pick) : null
  const targetKey = JSON.stringify(target)
  const pipeline = target ? pipelines.find((p) => p.id === target.pipelineId) : undefined
  // Черновик главной модели: значение модели — из строки «Модель», а не из запомненного.
  const draft = useMemo(() => (pipeline && target ? withTarget(withUploads(pipeline, drafts[pipeline.id] ?? loadLast(pipeline), uploads), target) : null),
    // target сравнивается по содержимому
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pipeline, drafts, uploads, targetKey])
  const setDraft = useCallback((f: Draft | ((d: Draft) => Draft)) => {
    if (!pipeline || !target) return
    setDrafts((all) => {
      const cur = withTarget(withUploads(pipeline, all[pipeline.id] ?? loadLast(pipeline), uploads), target)
      const next = typeof f === 'function' ? f(cur) : f
      rememberLast(pipeline, next)
      return { ...all, [pipeline.id]: next }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pipeline, uploads, targetKey])

  // «Повторить с другими настройками»: ссылка ?repeat=<прогон> кладёт файлы, выбор и настройки прогона в полосу.
  const repeat = params.get('repeat')
  useEffect(() => {
    if (!repeat || !pipelines.length || !tasks.length) return
    let dead = false
    api.getRun(repeat).then((d) => {
      const p = pipelines.find((x) => x.id === d.run.pipelineId)
      if (!p || dead) return
      const r = draftFromRun(p, d.run, originalUrl)
      const back = pickOfRun(tasks, d.run)
      // Сравнение моделей прогона стало «сравнить модели» в выборе — в черновике его больше нет.
      const draft = back?.compare && r.draft.vary?.param === MODEL_PARAM ? { ...r.draft, vary: null } : r.draft
      setUploads(r.uploads.map((u) => ({ ...u, url: u.url || '' })))
      setDrafts((all) => ({ ...all, [p.id]: draft }))
      setPick(back?.pick ?? null); setCompare(!!back?.compare); setFine(true)
      const next = new URLSearchParams(params); next.delete('repeat'); setParams(next, { replace: true })
    }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
    // params меняем сами, повторный запуск не нужен
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repeat, pipelines, tasks])

  // «Увеличить это» и «В sepia…» из ленты ComfyUI: ?pc=comfy/<путь>&kind=image[&pipeline=upscale] кладёт файл входом `fs:` в полосу.
  const pc = params.get('pc')
  const pcPipeline = params.get('pipeline')
  useEffect(() => {
    const f = parsePc(pc)
    if (!pc || !f || !pipelines.length || !tasks.length) return
    const kind = params.get('kind') === 'video' ? 'video' : 'image'
    const up = uploadOfFile(f.root, f.dir, { name: f.name, kind, size: 0 }, api.fsThumbUrl)
    setUploads([up]); setError(null)
    const want = pcPipeline ? pipelines.find((p) => p.id === pcPipeline) : undefined
    // Пайплайн из ссылки → строка каталога: модель — та, что выбирали в нём последней.
    const c = want && accepts(want, kind, 1) ? choiceOf(tasks, want.id, loadLast(want).values) : null
    setPick(c ? { task: c.task, models: [c.model], toggles: c.toggles } : null); setCompare(false)
    const next = new URLSearchParams(params); next.delete('pc'); next.delete('kind'); next.delete('pipeline'); setParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pc, pipelines, tasks])

  async function take(files: File[]) {
    if (!files.length) return
    setBusy(true); setError(null)
    try {
      const got = (await Promise.all(files.map((f) => api.upload(f, f.name)))).flat()
      const all = [...uploads, ...got]
      if (all.some((u) => u.kind !== all[0]!.kind)) throw new Error('Картинки и видео вместе не берём: брось что-то одно.')
      setUploads(all)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  // Файлы с этого ПК приходят уже готовыми «загрузками» (имя `fs:…`): те же проверки, что у настоящих загрузок.
  function addPicked(got: Upload[]) {
    setError(null)
    const all = mergePicked(uploads, got).list
    if (all.some((u) => u.kind !== all[0]!.kind)) { setError('Картинки и видео вместе не берём: брось что-то одно.'); return }
    setUploads(all)
  }

  const familyOf = useCallback((name: string) => loraList?.find((l) => l.name === name)?.family ?? pipeline?.lora?.family, [loraList, pipeline])
  const eachParam = pipeline ? mediaParam(pipeline) : undefined

  /**
   * Другая модель или галочка в той же задаче: черновик переезжает в её пайплайн (подсказка, файлы, сид, папка), как
   * раньше при смене варианта воркфлоу. Другая задача — у неё свой черновик, ничего не переносится.
   */
  function choose(next: TaskPick | null) {
    const nextTask = offer.find((t) => t.id === next?.task)
    const to = nextTask && next ? primaryTarget(nextTask, next) : null
    const toP = to ? pipelines.find((p) => p.id === to.pipelineId) : undefined
    if (pipeline && draft && toP && toP.id !== pipeline.id && next?.task === pick?.task) {
      const carried = carryVariant(pipeline, toP, draft, familyOf)
      rememberLast(toP, carried)
      setDrafts((all) => ({ ...all, [toP.id]: carried }))
    }
    if (next?.task !== pick?.task) setCompare(false)
    setPick(next)
  }

  const plan = useMemo(() => (pick && pipeline && draft ? requestsFor(offer, pipelines, pick, { pipeline, draft }, uploads, familyOf) : null), [offer, pipelines, pick, pipeline, draft, uploads, familyOf])
  const runs = plan?.runs ?? []
  const { quotes, error: quoteError } = useQuotes(runs.map((r) => r.req))
  const ready = runs.length > 0 && quotes.length === runs.length && quotes.every((q) => !!q)
  const seconds = quotes.reduce((s, q) => s + (q?.seconds ?? 0), 0)
  const steps = quotes.reduce((s, q) => s + (q?.steps ?? 0), 0)
  const overRuns = runs.filter((_, i) => quotes[i] && overBudget(quotes[i]!))
  const overLimit = overRuns.length > 0
  const label = (ids: string[]) => ids.map((id) => task?.models.find((m) => m.id === id)?.label ?? id).join(', ')
  const missing = pipeline && draft ? missingFields(pipeline, draft) : []

  function reset() { setUploads([]); setPick(null); setCompare(false); setFine(false) }

  /**
   * Поставить все прогоны выбора. Цену человек видел — сумму и, если дороже лимита, кнопку «Разрешить и запустить»:
   * каждому прогону уходит согласие на его показанную оценку (`launchRun`), один раз на все.
   */
  async function launch() {
    if (!ready) return
    setSending(true); setError(null)
    let done = 0
    try {
      for (const [i, r] of runs.entries()) { await launchRun(api, r.req, quotes[i]!); done++ }
      reset()
      onCreated()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      // Часть уже стоит в очереди: форму очищаем, чтобы повторное нажатие не поставило их второй раз.
      if (done > 0) { reset(); onCreated() }
      setError(done > 0 ? `Поставлено ${done} из ${runs.length}: ${errorText(e)}` : errorText(e))
    } finally {
      setSending(false)
    }
  }

  function toggleStyle(id: string) {
    if (!pipeline?.presets || !draft) return
    const cur = pickedStyles(draft)
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : pipeline.presets.map((x) => x.id).filter((x) => x === id || cur.includes(x))
    setDraft((d) => (next.length > 1 ? setPresetVary(d, next) : next.length === 1 ? selectPreset(pipeline, { ...d, vary: null }, next[0]!) : selectPreset(pipeline, { ...d, vary: null }, null)))
  }

  /** Строка оценки: одна модель — как раньше, «3 файла × 4 стиля = 12 шагов»; несколько прогонов — их число и сумма. */
  function estimate() {
    if (!pipeline || !draft) return null
    if (plan?.error) return <span role="alert" className="font-sans text-st-fail">{plan.error}</span>
    if (!runs.length) {
      return needsStyle(pipeline, draft) ? <span className="font-sans text-mute">Выбери стиль (или несколько — «Все»).</span>
        : missing.length ? <span className="font-sans text-mute">Не хватает: {missing.join(', ')} — в «Настройки».</span>
        : <span className="font-sans text-mute">Нечего запускать: {plan?.skipped.map((s) => `${label(s.models)} — ${s.why}`).join('; ')}</span>
    }
    if (quoteError) return <span role="alert" className="font-sans text-st-fail">{quoteError}</span>
    if (!ready) return <span className="font-sans text-mute">Считаю…</span>
    if (runs.length === 1) return <>{stepsFormula(runs[0]!.pipeline, runs[0]!.req, quotes[0]!.steps)} · ~{formatDuration(seconds)} карты</>
    return <>{countWord(runs.length, 'прогон', 'прогона', 'прогонов')} · {countWord(steps, 'шаг', 'шага', 'шагов')} · ~{formatDuration(seconds)} карты <span className="font-sans text-mute">всего</span></>
  }

  return (
    <section
      aria-label="Постановка"
      onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]) }}
      className={`rounded-lg border border-dashed p-3 md:p-4 ${over ? 'border-accent bg-accent-soft' : 'border-line bg-panel'}`}
    >
      <input ref={input} type="file" multiple accept="image/*,video/*,.zip,application/zip" className="sr-only" aria-label="Выбрать файлы" onChange={(e) => void take([...(e.target.files ?? [])])} />

      {uploads.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid size-10 place-items-center rounded-lg bg-accent-soft text-accent"><IconUpload /></span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">Перетащи картинки или видео сюда</div>
            <div className="text-[12px] text-mute">Можно сразу много, можно zip с картинками. С телефона — из галереи.</div>
          </div>
          <button type="button" disabled={busy} onClick={() => input.current?.click()} className={`${big} ${idle} w-full sm:w-auto`}>{busy ? 'Загружаю…' : 'Выбрать файлы'}</button>
          <PcFilesPicker onPick={addPicked} className="w-full sm:w-auto" />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ul className="flex min-w-0 flex-1 basis-full gap-2 overflow-x-auto px-1 pb-1 pt-2 sm:basis-0" aria-label="Загруженные файлы">
              {uploads.map((u) => (
                <li key={u.name} className="relative shrink-0">
                  {u.thumb
                    ? <img src={u.thumb} alt={u.original} onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-16 rounded-md bg-raise object-cover" />
                    : u.kind === 'video'
                    ? <video src={`${u.url}#t=0.1`} muted preload="metadata" className="size-16 rounded-md bg-stage object-cover" />
                    : <img src={u.url} alt={u.original} onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-16 rounded-md bg-raise object-cover" />}
                  <button type="button" aria-label={`Убрать ${u.original}`} onClick={() => setUploads((x) => x.filter((y) => y !== u))}
                    className="absolute -right-1.5 -top-1.5 grid size-5 cursor-pointer place-items-center rounded-full bg-ink text-[11px] text-bg">×</button>
                </li>
              ))}
            </ul>
            <button type="button" disabled={busy} onClick={() => input.current?.click()} className="min-h-9 cursor-pointer rounded-md border border-line px-3 text-mute hover:bg-raise hover:text-ink">{busy ? 'Загружаю…' : '+ ещё'}</button>
            <PcFilesPicker compact onPick={addPicked} />
            <button type="button" onClick={reset} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">убрать всё</button>
          </div>

          <TaskPicker tasks={offer} pick={pick} onPick={choose} compare={compare}
            onCompare={(v) => { setCompare(v); if (!v && pick) setPick({ ...pick, models: pick.models.slice(0, 1) }) }} />

          {pipeline && draft && (
            <>
              {pipeline.presets?.length ? (
                <div role="group" aria-label="Стиль" className="flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-[13px] text-mute">Стиль</span>
                  {pipeline.presets.map((p) => (
                    <button key={p.id} type="button" title={p.hint} aria-pressed={pickedStyles(draft).includes(p.id)} onClick={() => toggleStyle(p.id)}
                      className={`min-h-9 cursor-pointer rounded-full border px-3 py-1 ${pickedStyles(draft).includes(p.id) ? on + ' font-medium' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>{p.label}</button>
                  ))}
                  <button type="button" aria-pressed={pickedStyles(draft).length === pipeline.presets.length} onClick={() => setDraft((d) => setPresetVary(d, pipeline.presets!.map((p) => p.id)))}
                    className={`min-h-9 cursor-pointer rounded-full border px-3 ${pickedStyles(draft).length === pipeline.presets.length ? on + ' font-medium' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>Все</button>
                  {pickedStyles(draft).length > 0 && <button type="button" onClick={() => setDraft((d) => selectPreset(pipeline, { ...d, vary: null }, null))} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">снять</button>}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className="num min-w-0 flex-1 basis-full text-[13px] sm:basis-0" aria-live="polite">{estimate()}</p>
                <button type="button" aria-expanded={fine} onClick={() => setFine((v) => !v)} className="ml-auto min-h-10 cursor-pointer rounded-md px-2 text-mute hover:text-ink">Настройки</button>
                <button type="button" disabled={!ready || sending} onClick={() => void launch()} className={`${big} border-transparent bg-accent text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50`}>
                  {sending ? 'Ставлю…' : overLimit ? 'Разрешить и запустить' : runs.length > 1 ? `Запустить ${runs.length}` : 'Запустить'}
                </button>
              </div>
              {runs.length > 1 && plan?.skipped.length ? (
                <p className="text-[12px] text-mute">Не пойдут: {plan.skipped.map((s) => `${label(s.models)} — ${s.why}`).join('; ')}.</p>
              ) : null}
              {overLimit && (
                <p role="status" className="text-[12px] text-st-cancelling">
                  {runs.length === 1
                    ? <>Дороже лимита: ~{formatDuration(quotes[0]!.seconds)} карты при лимите {formatDuration(quotes[0]!.budget)}. Кнопка — согласие на этот запуск и до этой цены.</>
                    : <>Дороже лимита: {overRuns.map((r) => { const q = quotes[runs.indexOf(r)]!; return `${label(r.models)} — ~${formatDuration(q.seconds)} при лимите ${formatDuration(q.budget)}` }).join('; ')}. Кнопка — согласие на эти запуски и до этих цен.</>}
                </p>
              )}
              {fine && (
                <div className="flex flex-col gap-4 border-t border-line pt-3">
                  {/* Модель выбрана выше списком «Модель» — здесь её поля нет, чтобы выбор был в одном месте. */}
                  <ParamFieldList pipeline={pipeline} draft={draft} setDraft={setDraft}
                    skip={(p) => p.name === eachParam?.name || p.type === 'image' || p.type === 'video' || (p.name === MODEL_PARAM && (target?.params[MODEL_PARAM] !== undefined || compare))} />
                  <SaveBlock save={draft.save} compare={!!draft.vary || runs.length > 1} req={runs[0]?.req ?? null} onChange={(save) => { rememberSave(pipeline.id, save); setDraft((d) => ({ ...d, save })) }} />
                  <p className="text-[12px] text-mute">Значения по умолчанию; последние выборы запоминаются. <Link to={`/new?${new URLSearchParams({ pipeline: pipeline.id, ...(pick ? { model: pick.models[0]! } : {}) })}`} className="underline hover:text-ink">Подробная форма</Link></p>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
    </section>
  )
}
