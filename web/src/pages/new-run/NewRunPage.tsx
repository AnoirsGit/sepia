import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'
import { usePipelines } from '@/entities/pipeline/model/store'
import { useTasks } from '@/entities/task/model/store'
import { NewRunForm } from '@/features/new-run/ui/NewRunForm'
import type { Draft } from '@/features/new-run/model/request'
import { carryVariant } from '@/features/new-run/model/variants'
import { emptyDraft } from '@/features/composer/model/composer'
import { withTarget } from '@/features/composer/model/compare'
import { TaskPicker } from '@/features/task-pick/ui/TaskPicker'
import { loadPick, pickOfAddress, pickTask, primaryTarget, type TaskPick } from '@/features/task-pick/model/pick'
import { Page } from '@/shared/ui/Page'
import { Notice } from '@/shared/ui/Panel'

/**
 * Подробная форма: слева тот же выбор «что сделать × какой моделью», что в полосе, справа — все поля пайплайна, куда
 * он ведёт. Выбор живёт в адресе (`?pipeline=<id>&model=<строка>`): «Запустить с этим» и «Подробная форма» ведут сюда.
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
    <Page title="Новый прогон" note="Все поля пайплайна на одной странице.">
      {(error || tasksState.error) && <Notice tone="error">{error ?? tasksState.error}</Notice>}
      {(!loaded || !tasksState.loaded) && <p className="text-mute">Загружаю пайплайны…</p>}
      {pipeline && target && pick && (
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
