import type { Pipeline, Task } from '@contract'
import { ABOUT, SECTION_LABEL, sectionOf, taskPath, type SectionId } from '@/entities/task/lib/about'
import { modelTitle } from '@/entities/task/lib/models'
import { pickOfAddress, type TaskPick } from '@/features/task-pick/model/pick'
import { formatDuration } from '@/shared/lib/format'

export interface PipelineCardData {
  p: Pipeline
  /** Что выбрать на главном экране, чтобы пошёл именно этот пайплайн. null — в каталоге задач его нет. */
  pick: TaskPick | null
  to: string
  /** Одной фразой — о деле, а не о программе: полное описание с именами нод лежит в подробностях. */
  phrase: string
  models: Array<{ title: string; hint: string }>
  /** «Стиль → Krea 2 → «Доводить лица»» — где это лежит в «Создать». */
  where: string | null
}

const firstSentence = (s: string) => s.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? s

function cardOf(p: Pipeline, tasks: Task[]): PipelineCardData & { task: Task | null } {
  const pick = pickOfAddress(tasks, p.id, null)
  const task = tasks.find((t) => t.id === pick?.task) ?? null
  const own = task?.models.filter((m) => m.target.pipelineId === p.id || m.toggles.some((g) => g.target.pipelineId === p.id)) ?? []
  const toggles = own[0]?.toggles.filter((g) => pick?.toggles.includes(g.id)).map((g) => `«${g.label}»`) ?? []
  return {
    p, pick, task,
    to: task && pick ? taskPath(task.id, { model: pick.models[0]! }) : `/new?pipeline=${p.id}`,
    phrase: task && task.id !== 'other' ? ABOUT[task.id].phrase : firstSentence(p.description),
    models: own.map((m) => ({ title: [modelTitle(m), ...toggles].join(' + '), hint: m.hint })),
    where: task ? [task.label, own[0] && modelTitle(own[0]), ...toggles].filter(Boolean).join(' → ') : null,
  }
}

/** Пайплайны по тем же разделам, что в меню «Создать»; порядок внутри — как у задач. Пустых разделов нет. */
export function cardsBySection(pipelines: Pipeline[], tasks: Task[]): Array<{ id: SectionId; label: string; cards: PipelineCardData[] }> {
  const at = (t: Task | null) => (t ? tasks.indexOf(t) : tasks.length)
  const cards = pipelines.map((p) => cardOf(p, tasks)).sort((a, b) => at(a.task) - at(b.task))
  return (['image', 'video', 'other'] as const)
    .map((id) => ({ id, label: SECTION_LABEL[id], cards: cards.filter((c) => (c.task ? sectionOf(c.task, pipelines) : 'other') === id) }))
    .filter((s) => s.cards.length > 0)
}

const UNIT: Record<string, string> = { image: 'картинку', video: 'ролик', seed: 'вариант', text: 'строку' }

/** Сколько считает и сколько берёт за раз. Время — оценка из описания: точную цену покажет кнопка запуска. */
export function perRun(p: Pipeline): string {
  const each = p.each && p.params.find((x) => x.name === p.each!.param)
  if (!p.each || !each) return `~${formatDuration(p.estSeconds)} на запуск`
  return `~${formatDuration(p.estSeconds)} на ${UNIT[each.type] ?? 'шаг'} · до ${p.each.max} за раз`
}
