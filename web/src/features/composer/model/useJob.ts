import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import type { Upload } from '@contract'
import { choiceOf, MODEL_PARAM } from '@tasks'
import { api, errorText, originalUrl } from '@/shared/api'
import { launchRun, overBudget } from '@/features/approve-run/lib/launch'
import { parsePc } from '@/entities/comfy/lib/feed'
import { mediaParam } from '@/entities/pipeline/lib/media'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useRuns } from '@/entities/run/model/store'
import { ABOUT } from '@/entities/task/lib/about'
import { modelTitle } from '@/entities/task/lib/models'
import { useTasks } from '@/entities/task/model/store'
import { uploadOfFile } from '@/features/fs-browser/model/paths'
import { missingFields, stepsFormula, type Draft } from '@/features/new-run/model/request'
import { ALL, useLoras } from '@/features/new-run/model/useLoras'
import { useQuotes } from '@/features/new-run/model/useQuote'
import { carryVariant } from '@/features/new-run/model/variants'
import { fitPick, loadPick, pickOfRun, pickTask, primaryTarget, rememberPick, type TaskPick } from '@/features/task-pick/model/pick'
import { countWord, formatDuration } from '@/shared/lib/format'
import { afterLayers } from '@/shared/lib/useLayer'
import { requestsFor, withTarget } from './compare'
import { draftFromRun, loadLast, needsStyle, rememberLast, withUploads } from './composer'
import { addFiles, fitFiles, goOf, lostFiles, taskForFiles } from './job'
import { useJobStore } from './store'

/** Панель задания: что выбрано, что получится, сколько стоит и что с этим можно сделать. Вид — в `ui/JobPanel`. */
export function useJob(onCreated: () => void) {
  const pipelines = usePipelines((s) => s.pipelines)
  const pipelinesError = usePipelines((s) => s.error)
  const { tasks, loaded, error: tasksError, load } = useTasks()
  useEffect(() => { void load() }, [load])
  const st = useJobStore()
  const set = useJobStore.setState
  const [params, setParams] = useSearchParams()
  const [sending, setSending] = useState(false)
  const loraList = useLoras(ALL).list

  const task = tasks.find((t) => t.id === params.get('task'))
  const pick = useMemo(() => (task ? fitPick([task], st.picks[task.id] ?? null) ?? pickTask(task, loadPick(task.id)) : null), [task, st.picks])
  const target = task && pick ? primaryTarget(task, pick) : null
  const targetKey = JSON.stringify(target)
  const pipeline = target ? pipelines.find((p) => p.id === target.pipelineId) : undefined
  const { used, note: fitNote } = useMemo(() => fitFiles(pipeline, st.files), [pipeline, st.files])

  // Значение модели — из строки «Модель», а не из запомненного; файлы — из панели.
  const settle = useCallback((d: Draft | undefined) => withTarget(withUploads(pipeline!, d ?? loadLast(pipeline!), used), target!),
    // target сравнивается по содержимому
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pipeline, used, targetKey])
  const draft = useMemo(() => (pipeline && target ? settle(st.drafts[pipeline.id]) : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pipeline, targetKey, settle, st.drafts])
  const setDraft = useCallback((f: Draft | ((d: Draft) => Draft)) => {
    if (!pipeline) return
    set((s) => {
      const next = typeof f === 'function' ? f(settle(s.drafts[pipeline.id])) : f
      rememberLast(pipeline, next)
      return { drafts: { ...s.drafts, [pipeline.id]: next } }
    })
  }, [pipeline, settle, set])

  /** Перейти к задаче; null — к списку задач. `replace` — когда переход сделала страница, а не человек. */
  const goTask = useCallback((id: string | null, replace = false) => {
    set({ compare: false, ...(replace ? {} : { note: null, error: null }) })
    setParams(id ? { task: id } : {}, { replace })
  }, [set, setParams])

  // ── Приход по ссылке: модель из меню, «повторить», файлы с диска. Лишнее из адреса убираем: обновил страницу — не повторится. ──
  const model = params.get('model')
  useEffect(() => {
    if (!task || !model) return
    if (task.models.some((m) => m.id === model)) {
      const next = { ...pickTask(task, loadPick(task.id)), models: [model] }
      set((s) => ({ picks: { ...s.picks, [task.id]: fitPick([task], next) ?? next }, compare: false }))
    }
    setParams((p) => { p.delete('model'); return p }, { replace: true })
  }, [task, model, set, setParams])

  const repeat = params.get('repeat')
  useEffect(() => {
    if (!repeat || !pipelines.length || !tasks.length) return
    let dead = false
    api.getRun(repeat).then((d) => {
      if (dead) return
      const p = pipelines.find((x) => x.id === d.run.pipelineId)
      const back = pickOfRun(tasks, d.run)
      if (!p || !back) { set({ error: 'Повторить не выйдет: этого пайплайна больше нет.' }); setParams({}, { replace: true }); return }
      const r = draftFromRun(p, d.run, originalUrl)
      // Сравнение моделей прогона стало «сравнить модели» в выборе — в черновике его больше нет.
      const draft = back.compare && r.draft.vary?.param === MODEL_PARAM ? { ...r.draft, vary: null } : r.draft
      set((s) => ({ files: r.uploads.length || mediaParam(p) ? r.uploads : s.files, drafts: { ...s.drafts, [p.id]: draft }, picks: { ...s.picks, [back.pick.task]: back.pick }, compare: back.compare, fine: true, note: 'Файлы и настройки — как в том прогоне. Поменяй, что нужно.', error: null }))
      setParams({ task: back.pick.task }, { replace: true })
    }, (e) => { if (!dead) { set({ error: errorText(e) }); setParams({}, { replace: true }) } })
    return () => { dead = true }
  }, [repeat, pipelines, tasks, set, setParams])

  const pcKey = params.getAll('pc').join('\n')
  useEffect(() => {
    if (!pcKey || !pipelines.length || !tasks.length) return
    const kind = params.get('kind') === 'video' ? 'video' : 'image'
    const files = pcKey.split('\n').map(parsePc).filter((f) => f !== null).map((f) => uploadOfFile(f.root, f.dir, { name: f.name, kind, size: 0 }, api.fsThumbUrl))
    const want = pipelines.find((p) => p.id === params.get('pipeline'))
    // Пайплайн из ссылки → строка каталога: модель — та, что выбирали в нём последней.
    const c = want ? choiceOf(tasks, want.id, loadLast(want).values) : null
    set((s) => ({ files, note: null, error: null, ...(c ? { picks: { ...s.picks, [c.task]: { task: c.task, models: [c.model], toggles: c.toggles } }, compare: false } : {}) }))
    const id = c?.task ?? taskForFiles(tasks, pipelines, params.get('task'), kind)
    setParams({ ...(id ? { task: id } : {}), ...(model && id === params.get('task') ? { model } : {}) }, { replace: true })
    // Остальное из адреса читаем вместе с файлами, отдельного повода запускаться у него нет.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pcKey, pipelines, tasks])

  // ── Файлы ──
  // Большой файл едет минуту, и за это время человек мог сменить задачу или уйти. Поэтому задачу смотрим в тот миг, когда
  // файл доехал, а не когда его бросили; ушёл со страницы — null: файл ляжет в задание, но никого никуда не уведёт.
  const here = useRef<{ task: string | null; go: typeof goTask } | null>(null)
  useEffect(() => {
    here.current = { task: task?.id ?? null, go: goTask }
    return () => { here.current = null }
  }, [task, goTask])

  const put = useCallback((got: Upload[]) => {
    const r = addFiles(useJobStore.getState().files, got)
    if (r.error || !r.files.length) { set({ error: r.error }); return }
    set({ files: r.files, note: r.note, error: null })
    const now = here.current?.task ?? null
    const next = taskForFiles(useTasks.getState().tasks, usePipelines.getState().pipelines, now, r.files[0]!.kind)
    // Открытое окно выбора — про прежнюю задачу: сначала закрываем его, потом меняем адрес.
    if (here.current && next !== now) afterLayers(() => here.current?.go(next, now !== null))
  }, [set])

  const take = useCallback(async (files: File[]) => {
    if (!files.length) return
    set((s) => ({ uploading: s.uploading + 1, error: null }))
    const got = await Promise.allSettled(files.map((f) => api.upload(f, f.name)))
    set((s) => ({ uploading: s.uploading - 1 }))
    const good = got.flatMap((x) => (x.status === 'fulfilled' ? x.value : []))
    if (good.length) put(good)
    // Один негодный файл не отменяет остальные, но называем его по имени: молча пропавший файл и есть «непонятно».
    const lost = lostFiles(files.flatMap((f, i) => { const x = got[i]!; return x.status === 'rejected' ? [{ name: f.name, why: errorText(x.reason) }] : [] }))
    if (lost) set((s) => ({ error: [s.error, lost].filter(Boolean).join(' ') }))
  }, [put, set])

  const removeFile = (u: Upload) => set((s) => ({ files: s.files.filter((x) => x !== u), note: null }))
  const clearFiles = () => set({ files: [], note: null })

  // ── Модель ──
  const familyOf = useCallback((name: string) => loraList?.find((l) => l.name === name)?.family ?? pipeline?.lora?.family, [loraList, pipeline])
  /** Другая модель или галочка: черновик переезжает в её пайплайн (подсказка, сид, папка) — выбранное не теряется. */
  function choose(next: TaskPick) {
    if (!task) return
    const to = primaryTarget(task, next)
    const toP = to ? pipelines.find((p) => p.id === to.pipelineId) : undefined
    const carried = pipeline && draft && toP && toP.id !== pipeline.id ? carryVariant(pipeline, toP, draft, familyOf) : null
    if (toP && carried) rememberLast(toP, carried)
    rememberPick(next)
    set((s) => ({ picks: { ...s.picks, [task.id]: next }, ...(toP && carried ? { drafts: { ...s.drafts, [toP.id]: carried } } : {}) }))
  }
  function setCompare(on: boolean) {
    set({ compare: on })
    if (!on && pick && pick.models.length > 1) choose({ ...pick, models: pick.models.slice(0, 1) })
  }

  // ── Что получится и сколько стоит ──
  const plan = useMemo(() => (task && pick && pipeline && draft ? requestsFor([task], pipelines, pick, { pipeline, draft }, used, familyOf) : null), [task, pipelines, pick, pipeline, draft, used, familyOf])
  const runs = plan?.runs ?? []
  const key = JSON.stringify(runs.map((r) => r.req))
  const { quotes, error: quoteError, retry: requote } = useQuotes(runs.map((r) => r.req))
  const quoted = runs.length > 0 && quotes.length === runs.length
  const sum = (f: 'seconds' | 'wallSeconds' | 'steps') => quotes.reduce((s, q) => s + q[f], 0)
  const names = (ids: string[]) => ids.map((id) => { const m = task?.models.find((x) => x.id === id); return m ? modelTitle(m) : id }).join(', ')
  const over = quoted ? runs.flatMap((r, i) => (overBudget(quotes[i]!) ? [{ name: names(r.models), seconds: quotes[i]!.seconds, budget: quotes[i]!.budget }] : [])) : []
  const skipped = (plan?.skipped ?? []).map((s) => `${names(s.models)} — ${s.why}`)
  const media = pipeline ? mediaParam(pipeline) : undefined
  const cardless = quoted && sum('seconds') === 0
  // Согласие дают на странице прогона: вернулся оттуда — просить второй раз не о чем.
  const recent = useRuns((s) => s.runs)
  const asking = st.asking.filter((id) => (recent.find((r) => r.id === id)?.status ?? 'waiting_approval') === 'waiting_approval')

  const go = goOf({
    verb: task ? ABOUT[task.id].verb : '',
    needs: media ? (media.type as 'image' | 'video') : null,
    files: used.length,
    needStyle: !!pipeline && !!draft && needsStyle(pipeline, draft),
    missing: pipeline && draft ? missingFields(pipeline, draft) : [],
    blocked: plan?.error ?? (plan && !runs.length ? skipped.join('; ') : null),
    quoted, quoteError, sending,
    price: `~${formatDuration(cardless ? sum('wallSeconds') : sum('seconds'))}`,
    over: over.length > 0,
    again: st.sent === key,
  })
  /** Строка под ценой: из чего она сложилась. */
  const formula = !quoted ? null
    : `${runs.length === 1 ? stepsFormula(runs[0]!.pipeline, runs[0]!.req, quotes[0]!.steps) : `${countWord(runs.length, 'прогон', 'прогона', 'прогонов')}, ${countWord(sum('steps'), 'шаг', 'шага', 'шагов')}`}${cardless ? ' · видеокарта не нужна' : ''}`

  /**
   * Поставить все прогоны выбора. Цену человек видел на кнопке; дороже лимита — кнопка звалась «Разрешить», и это согласие
   * на каждую показанную оценку (`launchRun`). Файлы и настройки остаются: следующая мысль обычно «а если другой моделью».
   */
  async function launch() {
    if (!go.enabled) return
    if (go.act === 'quote') { requote(); return }
    setSending(true); set({ error: null, note: null })
    const { partial: done, asking: before } = useJobStore.getState()
    const sent = [...done]
    const asking = done.length ? [...before] : []
    try {
      for (const [i, r] of runs.entries()) {
        const k = JSON.stringify(r.req)
        if (done.includes(k)) continue
        const run = await launchRun(api, r.req, quotes[i]!)
        sent.push(k)
        // Цена могла вырасти, пока человек нажимал: такой прогон создан, но без нового «да» с места не сдвинется.
        if (run.status === 'waiting_approval') asking.push(run.id)
      }
      set({ sent: key, asking, partial: [] })
      onCreated()
    } catch (e) {
      // Часть уже стоит в очереди: запоминаем какая, чтобы повторное нажатие не поставило её второй раз.
      set({ partial: sent, asking, error: sent.length ? `Поставлено ${sent.length} из ${runs.length}: ${errorText(e)} Нажми ещё раз — поставлю остальное.` : errorText(e) })
      if (sent.length) onCreated()
    } finally {
      setSending(false)
    }
  }

  return {
    tasks, pipelines, loading: !loaded, tasksError: tasksError ?? pipelinesError, task, pick, pipeline, draft, setDraft, target,
    files: st.files, used, media, busy: st.uploading > 0, put, take, removeFile, clearFiles,
    compare: st.compare, setCompare, choose, goTask,
    fine: st.fine, setFine: (fine: boolean) => set({ fine }),
    note: st.note, fitNote, error: st.error,
    placed: !sending && runs.length > 0 && st.sent === key, asking, runs, go, formula, over, skipped, blocked: plan?.error ?? null, quoteError, launch,
  }
}
export type Job = ReturnType<typeof useJob>
