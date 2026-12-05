import type { NewRun, Pipeline, Task, TaskTarget, Upload } from '@contract'
import { planChoice } from '@tasks'
import { carryVariant } from '@/features/new-run/model/variants'
import { missingFields, type Draft } from '@/features/new-run/model/request'
import type { TaskPick } from '@/features/task-pick/model/pick'
import { needsStyle, requestOf, withUploads } from './composer'

/** Один прогон из выбора: пайплайн, запрос и какие строки «Модель» он считает. */
export interface PlannedReq { pipeline: Pipeline; req: NewRun; models: string[] }

/** Значение модели из строки ложится поверх черновика: запомненное или перенесённое значение его не перебьёт. */
export const withTarget = (d: Draft, target: TaskTarget): Draft => ({ ...d, values: { ...d.values, ...target.params } })

/**
 * Выбор «задача × модели» → запросы. Одна модель — один прогон. «Сравнить модели» — модели одного пайплайна одним
 * прогоном со сравнением по модели, разных пайплайнов — по прогону на пайплайн (`planChoice` из shared/tasks.ts);
 * отдельной «пачки» нет. Черновик главной модели переносится к остальным так же, как при смене модели в форме.
 * Прогон, которому чего-то не хватает (стиль, поле), пропускается и попадает в `skipped` с причиной.
 */
export function requestsFor(
  tasks: Task[], pipelines: Pipeline[], pick: TaskPick, main: { pipeline: Pipeline; draft: Draft }, uploads: Upload[],
  familyOf: (name: string) => string | undefined,
): { runs: PlannedReq[]; skipped: Array<{ models: string[]; why: string }>; error: string | null } {
  // У черновика уже своё сравнение (стили, денойз) — оно одно на прогон, поэтому модели не сводятся в один прогон.
  const plan = planChoice(tasks, { task: pick.task, models: pick.models, toggles: pick.toggles }, { split: !!main.draft.vary })
  if ('error' in plan) return { runs: [], skipped: [], error: plan.error }
  const runs: PlannedReq[] = []
  const skipped: Array<{ models: string[]; why: string }> = []
  for (const r of plan.runs) {
    const p = pipelines.find((x) => x.id === r.pipelineId)
    if (!p) { skipped.push({ models: r.models, why: `нет пайплайна «${r.pipelineId}»` }); continue }
    let d = withUploads(p, p.id === main.pipeline.id ? main.draft : carryVariant(main.pipeline, p, main.draft, familyOf), uploads)
    d = withTarget(d, { pipelineId: p.id, params: r.params })
    if (r.vary) d = { ...d, vary: { param: r.vary.param, values: r.vary.values.map(String) } }
    const missing = missingFields(p, d)
    if (needsStyle(p, d)) { skipped.push({ models: r.models, why: 'не выбран стиль' }); continue }
    if (missing.length) { skipped.push({ models: r.models, why: `не хватает: ${missing.join(', ')}` }); continue }
    runs.push({ pipeline: p, req: requestOf(p, d), models: r.models })
  }
  return { runs, skipped, error: null }
}
