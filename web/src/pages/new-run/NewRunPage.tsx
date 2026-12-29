import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { usePipelines } from '@/entities/pipeline/model/store'
import { taskPath } from '@/entities/task/lib/about'
import { useTasks } from '@/entities/task/model/store'
import { api, errorText } from '@/shared/api'
import { NewRunForm } from '@/features/new-run/ui/NewRunForm'
import type { Draft } from '@/features/new-run/model/request'
import { carryVariant } from '@/features/new-run/model/variants'
import { draftFromRun, emptyDraft } from '@/features/composer/model/composer'
import { withTarget } from '@/features/composer/model/compare'
import { TaskPicker } from '@/features/task-pick/ui/TaskPicker'
import { loadPick, pickOfAddress, pickOfRun, pickTask, primaryTarget, type TaskPick } from '@/features/task-pick/model/pick'
import { Page } from '@/shared/ui/Page'
import { Notice } from '@/shared/ui/Panel'

/**
 * Подробная форма: слева тот же выбор «что сделать × какой моделью», что на главном экране, справа — все поля
 * пайплайна разом. Обычное задание ставят на главном; сюда идут, когда надо видеть каждое поле. Выбор живёт в адресе
 * (`?pipeline=<id>&model=<строка>`).
 */
export function NewRunPage() {
  const { pipelines, loaded, error, load } = usePipelines()
  const tasksState = useTasks()
  const { tasks, load: loadTasks } = tasksState
  const [params, setParams] = useSearchParams()
  useEffect(() => { void load(); void loadTasks() }, [load, loadTasks])
  // Черновик, который переезжает в форму другого пайплайна: при смене модели или «Открыть в …» у LoRA.
  const [carry, setCarry] = useState<{ pipelineId: string; draft: Draft } | null>(null)
  const latest = useRef<Draft | null>(null)
  const onDraft = useCallback((d: Draft) => { latest.current = d }, [])

  // `?repeat=<прогон>` кладёт поля прогона в форму: по старым ссылкам, новые ведут на главный экран.
  const repeat = params.get('repeat')
  const [repeatError, setRepeatError] = useState<string | null>(null)
  useEffect(() => {
    if (!repeat || !pipelines.length || !tasks.length) return
    let dead = false
    api.getRun(repeat).then(({ run }) => {
      if (dead) return
      const p = pipelines.find((x) => x.id === run.pipelineId)
      const model = pickOfRun(tasks, run)?.pick.models[0]
      if (p) setCarry({ pipelineId: p.id, draft: draftFromRun(p, run).draft })
      setRepeatError(p ? null : `Пайплайна «${run.pipelineId}» больше нет — повторить прогон не на чем.`)
      setParams(p ? { pipeline: p.id, ...(model ? { model } : {}) } : {}, { replace: true })
    }, (e) => { if (!dead) { setRepeatError(errorText(e)); setParams({}, { replace: true }) } })
    return () => { dead = true }
  }, [repeat, pipelines, tasks, setParams])

  const pid = params.get('pipeline')
  const pick: TaskPick | null = (pid ? pickOfAddress(tasks, pid, params.get('model')) : null) ?? (tasks[0] ? pickTask(tasks[0], loadPick(tasks[0].id)) : null)
  const task = tasks.find((t) => t.id === pick?.task)
  const target = task && pick ? primaryTarget(task, pick) : null
  const pipeline = target ? pipelines.find((p) => p.id === target.pipelineId) : undefined

  /** Другая строка «Модель» или галочка: в той же задаче черновик переезжает (подсказка, файлы, папка), в другой — с нуля. */
  function choose(next: TaskPick | null) {
    const t = tasks.find((x) => x.id === next?.task)
    const to = t && next ? primaryTarget(t, next) : null
    const toP = to ? pipelines.find((p) => p.id === to.pipelineId) : undefined
    if (!next || !to || !toP) return // на этой странице задача выбрана всегда
    const d = latest.current
    const base = pipeline && d && next.task === pick?.task ? (pipeline.id === toP.id ? d : carryVariant(pipeline, toP, d, () => pipeline.lora?.family)) : emptyDraft(toP)
    setCarry({ pipelineId: toP.id, draft: withTarget(base, to) })
    setParams({ pipeline: toP.id, model: next.models[0]! })
  }

  return (
    <Page title="Подробная форма" note={<>
      Все поля на одной странице. Для обычного задания быстрее{' '}
      <Link to={pick ? taskPath(pick.task, { model: pick.models[0]! }) : '/'} className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">главный экран</Link>
      : там остаётся только то, что нужно для выбранного дела.
    </>}>
      {(error || tasksState.error || repeatError) && <Notice tone="error">{error ?? tasksState.error ?? repeatError}</Notice>}
      {!error && !tasksState.error && (!loaded || !tasksState.loaded) && <p className="text-mute">Загружаю…</p>}
      {/* Пока прогон не пришёл, форму не показываем: она взяла бы пустой черновик и второй раз его не прочла бы. */}
      {repeat && loaded && tasksState.loaded && <p className="text-mute">Загружаю прогон…</p>}
      {!repeat && pipeline && target && pick && (
        <div className="grid gap-6 lg:grid-cols-[19rem_minmax(0,1fr)] lg:gap-8">
          <div className="min-w-0">
            <TaskPicker tasks={tasks} pick={pick} onPick={choose} cols={1} />
          </div>
          <div className="min-w-0">
            {/* key: другая строка «Модель» — новая форма; черновик переносит `carry`, а не перетёкшие значения. */}
            <NewRunForm key={`${pipeline.id}:${pick.models[0]}`} pipeline={pipeline} onDraft={onDraft}
              initial={withTarget(carry?.pipelineId === pipeline.id ? carry.draft : emptyDraft(pipeline), target)}
              onSwitch={(pipelineId, draft) => { setCarry({ pipelineId, draft }); setParams({ pipeline: pipelineId }) }} />
          </div>
        </div>
      )}
    </Page>
  )
}
