import type { Run, Task, TaskTarget, TaskToggle } from '@contract'
import { choiceOf, MODEL_PARAM, resolveChoice } from '@tasks'

/**
 * Выбор в форме (шаг 6в): задача, модели и галочки. Моделей несколько — «сравнить модели». Первая — главная: её
 * пайплайн, стили и настройки видны в форме, к остальным черновик переносится.
 */
export interface TaskPick {
  task: string
  models: string[]
  toggles: string[]
}

/** Выбор задачи: её последняя модель и галочки (если они ещё есть), иначе первая модель — модель по умолчанию. */
export function pickTask(task: Task, last: TaskPick | null): TaskPick {
  const model = last?.models.find((id) => task.models.some((m) => m.id === id)) ?? task.models[0]!.id
  const toggles = (last?.toggles ?? []).filter((g) => task.models.find((m) => m.id === model)?.toggles.some((x) => x.id === g))
  return { task: task.id, models: [model], toggles }
}

/** Выбор, сверенный с тем, что предложено для этих файлов: пропавшие модели и галочки уходят. null — задачи больше нет. */
export function fitPick(offer: Task[], pick: TaskPick | null): TaskPick | null {
  const task = offer.find((t) => t.id === pick?.task)
  if (!task || !pick) return null
  const models = pick.models.filter((id) => task.models.some((m) => m.id === id))
  if (!models.length) return pickTask(task, null)
  const toggles = pick.toggles.filter((g) => models.some((id) => task.models.find((m) => m.id === id)?.toggles.some((x) => x.id === g)))
  return models.length === pick.models.length && toggles.length === pick.toggles.length ? pick : { ...pick, models, toggles }
}

/** Клик по строке «Модель»: без сравнения — только она; со сравнением — добавить или убрать (последнюю не снять). */
export function clickModel(pick: TaskPick, id: string, compare: boolean): TaskPick {
  if (!compare) return { ...pick, models: [id] }
  if (!pick.models.includes(id)) return { ...pick, models: [...pick.models, id] }
  return pick.models.length > 1 ? { ...pick, models: pick.models.filter((x) => x !== id) } : pick
}

/** Галочки, которые есть хоть у одной выбранной модели. `only` — у каких моделей она есть, если не у всех. */
export function togglesOf(task: Task, pick: TaskPick): Array<Omit<TaskToggle, 'target'> & { only: string[] | null }> {
  const chosen = task.models.filter((m) => pick.models.includes(m.id))
  const out = new Map<string, Omit<TaskToggle, 'target'> & { only: string[] | null }>()
  for (const m of chosen) for (const g of m.toggles) if (!out.has(g.id)) out.set(g.id, { id: g.id, label: g.label, ...(g.hint ? { hint: g.hint } : {}), only: null })
  for (const g of out.values()) {
    const have = chosen.filter((m) => m.toggles.some((x) => x.id === g.id))
    if (have.length < chosen.length) g.only = have.map((m) => m.label)
  }
  return [...out.values()]
}

/** Куда ведёт главная (первая) модель с теми галочками, что у неё есть. */
export function primaryTarget(task: Task, pick: TaskPick): TaskTarget | null {
  const m = task.models.find((x) => x.id === pick.models[0])
  if (!m) return null
  const r = resolveChoice([task], { task: task.id, model: m.id, toggles: pick.toggles.filter((g) => m.toggles.some((x) => x.id === g)) })
  return 'target' in r ? r.target : null
}

/**
 * «Повторить с другими настройками»: прогон → выбор. Сравнение по параметру модели становится «сравнить модели»
 * (по строке на значение); чего в каталоге нет — остаётся сравнением внутри прогона.
 */
export function pickOfRun(tasks: Task[], run: Pick<Run, 'pipelineId' | 'params' | 'vary'>): { pick: TaskPick; compare: boolean } | null {
  const c = choiceOf(tasks, run.pipelineId, run.params)
  if (!c) return null
  const base = { pick: { task: c.task, models: [c.model], toggles: c.toggles }, compare: false }
  if (run.vary?.param !== MODEL_PARAM) return base
  const task = tasks.find((t) => t.id === c.task)!
  const ways = (id: string) => { const m = task.models.find((x) => x.id === id)!; return [m.target, ...m.toggles.map((g) => g.target)] }
  const ids = run.vary.values.map((v) => task.models.find((m) => ways(m.id).some((t) => t.pipelineId === run.pipelineId && t.params[MODEL_PARAM] === String(v)))?.id)
  if (ids.some((x) => !x)) return base
  return { pick: { ...base.pick, models: ids as string[] }, compare: true }
}

/**
 * Адрес подробной формы → выбор: `?pipeline=<id>&model=<строка>`. Строка задана и ведёт в этот пайплайн (сама или
 * галочкой) — она; иначе первая строка этого пайплайна. null — пайплайна в каталоге нет.
 */
export function pickOfAddress(tasks: Task[], pipelineId: string, model: string | null): TaskPick | null {
  for (const t of tasks) {
    const m = t.models.find((x) => x.id === model)
    if (!m) continue
    if (m.target.pipelineId === pipelineId) return { task: t.id, models: [m.id], toggles: [] }
    const g = m.toggles.find((x) => x.target.pipelineId === pipelineId)
    if (g) return { task: t.id, models: [m.id], toggles: [g.id] }
  }
  const c = choiceOf(tasks, pipelineId)
  return c ? { task: c.task, models: [c.model], toggles: c.toggles } : null
}

// ── Последний выбор в задаче: модель и галочки. Память может быть закрыта — тогда как в первый раз. ─────────────────
const key = (task: string) => `sepia.pick.${task}`

export function loadPick(task: string): TaskPick | null {
  try {
    const v = JSON.parse(localStorage.getItem(key(task)) ?? 'null') as Partial<TaskPick> | null
    if (v && Array.isArray(v.models) && Array.isArray(v.toggles)) return { task, models: v.models.filter((x) => typeof x === 'string'), toggles: v.toggles.filter((x) => typeof x === 'string') }
  } catch { /* нет или битое */ }
  return null
}
export function rememberPick(p: TaskPick): void {
  // Запоминается главная модель: сравнение — разовое действие.
  try { localStorage.setItem(key(p.task), JSON.stringify({ models: p.models.slice(0, 1), toggles: p.toggles })) } catch { /* ничего */ }
}
