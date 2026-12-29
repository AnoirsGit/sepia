// Каталог «задача × модель» (шаг 6в). Чистые функции без React и без Node: их берут фронт (форма), сервер (`GET /tasks`)
// и агент на шаге 7 (MCP). Прогон остаётся «пайплайн + параметры» — каталог только переводит в них выбор человека:
// «что сделать» (задача), «какой моделью» (строка списка) и галочки.
import { TASKS, type DiskChoice, type ModelChoice, type ModelFile, type ModelKind, type Pipeline, type Task, type TaskId, type TaskModel, type TaskTarget, type Vary } from './types.ts'

/** Подписи задач — кнопки «Что сделать». Порядок кнопок — порядок `TASKS`. */
export const TASK_LABELS: Record<TaskId, string> = {
  upscale: 'Апскейл фото',
  'upscale-video': 'Апскейл видео',
  restyle: 'Стиль',
  faces: 'Лица',
  'product-scene': 'Товар в сцене',
  banner: 'Баннер',
  film: 'Ролик из описания',
  unity: 'Съёмка сцены Unity',
  other: 'Другое',
}

/** Параметр, который задаёт строка «Модель»: во всех пайплайнах он называется `model`. */
export const MODEL_PARAM = 'model'

/** Нужна ли пайплайну видеокарта. Не нужна — только команде, которая сама так сказала (`runner.card: false`, шаг 10). */
export const needsCard = (p: Pipeline): boolean => p.runner?.card !== false

export const isDiskChoice = (c: ModelChoice | DiskChoice): c is DiskChoice => 'disk' in c && c.disk === true

/** Файлы моделей с диска по видам — то, что отдаёт `GET /models?kind=`. Вида нет — список неизвестен. */
export type DiskModels = Partial<Record<ModelKind, ModelFile[]>>

export interface TaskCatalog {
  tasks: Task[]
  /** Нестыковки между пайплайнами по-русски (две строки с одним ключом, галочка без базового пайплайна). */
  problems: string[]
}

/** Выбор человека или агента: задача, модель, галочки. */
export interface TaskChoice {
  task: string
  model: string
  toggles?: string[]
}

/** Прогон, в который превращается выбор: пайплайн, значение модели или сравнение по ней (`vary`). */
export interface PlannedRun {
  pipelineId: string
  params: Record<string, string>
  vary?: Vary
  models: string[] // какие строки «Модель» в нём считаются
}

type Row = Pick<TaskModel, 'id' | 'label' | 'hint' | 'source'> & { params: Record<string, string> }

/** Параметр модели пайплайна, если он есть. */
const modelParam = (p: Pipeline) => p.params.find((x) => x.name === MODEL_PARAM && x.type === 'model')

/** Какие файлы ждёт пайплайн: вид первого файлового параметра. */
const mediaOf = (p: Pipeline): TaskModel['media'] => {
  const m = p.params.find((x) => x.type === 'image' || x.type === 'video')
  return m ? (m.type as 'image' | 'video') : null
}

/** Подпись файла с диска: без папки и расширения, подчёркивания — пробелами. `4x_NMKD-Siax_200k.pth` → «4x NMKD-Siax 200k». */
export const fileLabel = (name: string): string => (name.split('/').pop() ?? name).replace(/\.[^.]+$/, '').replace(/_/g, ' ')

/** Первая фраза описания — строка описания для пайплайна без своих строк «Модель». */
const firstSentence = (s: string): string => s.split(/(?<=[.!?])\s/)[0] ?? s

/** Виды моделей, которые надо прочитать с диска, чтобы построить каталог. */
export function diskKinds(pipelines: Pipeline[]): ModelKind[] {
  const kinds = new Set<ModelKind>()
  for (const p of pipelines) {
    const kind = modelParam(p)?.kind
    if (kind && p.choices?.some(isDiskChoice)) kinds.add(kind)
  }
  return [...kinds]
}

/** Строки «Модель» одного пайплайна. */
function rowsOf(p: Pipeline, disk: DiskModels): Row[] {
  // Без своих строк пайплайн — одна строка под своим названием: так в «Другое» попадают импортированные графы.
  if (!p.choices?.length) return [{ id: p.id, label: p.title, hint: firstSentence(p.description), source: 'manifest', params: {} }]
  const rows: Row[] = []
  const prm = modelParam(p)
  for (const c of p.choices) {
    if (!isDiskChoice(c)) {
      rows.push({ id: c.id, label: c.label, hint: c.hint, source: 'manifest', params: c.value !== undefined && prm ? { [MODEL_PARAM]: c.value } : {} })
      continue
    }
    if (!prm?.kind) continue
    const def = prm.default !== undefined ? String(prm.default) : undefined
    // Список с диска не прочитан (ComfyUI на другом ПК, ошибка) — одна строка: файл по умолчанию. Задача не пропадает.
    const names = disk[prm.kind]?.map((f) => f.name) ?? (def ? [def] : [])
    // Файл по умолчанию — первым: он и будет выбран, если человек ничего не трогал. Остальные — по имени.
    const sorted = [...names].sort((a, b) => Number(b === def) - Number(a === def) || a.localeCompare(b))
    for (const name of sorted) {
      if (rows.some((r) => r.params[MODEL_PARAM] === name)) continue // уже объявлен строкой с названием
      rows.push({ id: name, label: fileLabel(name), hint: c.notes?.[name] ?? 'файл с диска, описания нет', source: 'disk', params: { [MODEL_PARAM]: name } })
    }
  }
  return rows
}

/**
 * Собрать каталог задач из пайплайнов (и, если есть, списков моделей с диска). Строки задачи — по пайплайнам от
 * дешёвых к дорогим (`estSeconds`, как в `GET /pipelines`): первая — модель по умолчанию. Пайплайн с `toggle` строк
 * не добавляет — он становится галочкой у строки с тем же ключом. Модель другого семейства в чужую форму не попадёт по
 * устройству: строка всегда ведёт в тот пайплайн, который её объявил.
 */
export function buildTasks(pipelines: Pipeline[], disk: DiskModels = {}): TaskCatalog {
  const problems: string[] = []
  const ordered = [...pipelines].sort((a, b) => a.estSeconds - b.estSeconds || a.id.localeCompare(b.id))
  const byTask = new Map<TaskId, TaskModel[]>()
  for (const p of ordered) {
    if (p.toggle) continue
    const task = p.task ?? 'other'
    const list = byTask.get(task) ?? []
    for (const r of rowsOf(p, disk)) {
      const twin = list.find((m) => m.id === r.id)
      if (twin) { problems.push(`задача «${task}»: модель «${r.id}» есть и у «${twin.target.pipelineId}», и у «${p.id}» — оставлена первая`); continue }
      list.push({ id: r.id, label: r.label, hint: r.hint, source: r.source, media: mediaOf(p), target: { pipelineId: p.id, params: r.params }, toggles: [] })
    }
    byTask.set(task, list)
  }
  for (const p of ordered) {
    if (!p.toggle) continue
    const task = p.task ?? 'other'
    for (const r of rowsOf(p, disk)) {
      const base = byTask.get(task)?.find((m) => m.id === r.id)
      if (!base) { problems.push(`«${p.id}»: галочка «${p.toggle.label}» у модели «${r.id}», а пайплайна без галочки с этой моделью в задаче «${task}» нет`); continue }
      if (base.toggles.some((t) => t.id === p.toggle!.id)) { problems.push(`«${p.id}»: галочка «${p.toggle.id}» у модели «${r.id}» уже есть`); continue }
      base.toggles.push({ id: p.toggle.id, label: p.toggle.label, ...(p.toggle.hint ? { hint: p.toggle.hint } : {}), target: { pipelineId: p.id, params: r.params } })
    }
  }
  const tasks = TASKS.filter((id) => byTask.get(id)?.length).map((id) => ({ id, label: TASK_LABELS[id], models: byTask.get(id)! }))
  return { tasks, problems }
}

const list = (xs: string[]) => xs.join(', ') || 'ничего'

/**
 * Выбор → куда он ведёт: пайплайн и значение параметра модели. Ошибка — словами, с тем, что есть: агент (шаг 7)
 * поправит вызов по ней. Галочка — одна за раз: пайплайнов «с двумя галочками» нет.
 */
export function resolveChoice(tasks: Task[], choice: TaskChoice): { target: TaskTarget } | { error: string } {
  const t = tasks.find((x) => x.id === choice.task)
  if (!t) return { error: `Нет задачи «${choice.task}». Есть: ${list(tasks.map((x) => x.id))}.` }
  const m = t.models.find((x) => x.id === choice.model)
  if (!m) return { error: `У задачи «${t.label}» нет модели «${choice.model}». Есть: ${list(t.models.map((x) => x.id))}.` }
  const toggles = [...new Set(choice.toggles ?? [])]
  if (!toggles.length) return { target: m.target }
  if (toggles.length > 1) return { error: `Галочки «${toggles.join('», «')}» вместе не бывают: выбери одну.` }
  const g = m.toggles.find((x) => x.id === toggles[0])
  if (!g) return { error: `У модели «${m.label}» нет галочки «${toggles[0]}». Есть: ${list(m.toggles.map((x) => x.id))}.` }
  return { target: g.target }
}

/**
 * «Сравнить модели»: несколько строк одной задачи → прогоны. Модели одного пайплайна сводятся в один прогон со
 * сравнением по параметру модели (`vary`) — получится таблица «файл × модель»; модели разных пайплайнов — отдельные
 * прогоны. `split` — не сводить (у прогона уже есть своё сравнение, а `vary` один). Галочка достаётся тем моделям,
 * у которых она есть; остальные идут без неё.
 */
export function planChoice(tasks: Task[], choice: { task: string; models: string[]; toggles?: string[] }, opts: { split?: boolean } = {}): { runs: PlannedRun[] } | { error: string } {
  if (!choice.models.length) return { error: 'Выбери хотя бы одну модель.' }
  const t = tasks.find((x) => x.id === choice.task)
  if (!t) return { error: `Нет задачи «${choice.task}». Есть: ${list(tasks.map((x) => x.id))}.` }
  const runs: PlannedRun[] = []
  for (const id of new Set(choice.models)) {
    const m = t.models.find((x) => x.id === id)
    const own = (choice.toggles ?? []).filter((g) => m?.toggles.some((x) => x.id === g))
    const r = resolveChoice(tasks, { task: t.id, model: id, toggles: own })
    if ('error' in r) return r
    const value = r.target.params[MODEL_PARAM]
    const join = opts.split || value === undefined ? undefined : runs.find((x) => x.pipelineId === r.target.pipelineId && (x.vary || x.params[MODEL_PARAM] !== undefined))
    if (!join) { runs.push({ pipelineId: r.target.pipelineId, params: { ...r.target.params }, models: [id] }); continue }
    if (!join.vary) {
      join.vary = { param: MODEL_PARAM, values: [join.params[MODEL_PARAM]!] }
      delete join.params[MODEL_PARAM]
    }
    join.vary.values.push(value!)
    join.models.push(id)
  }
  return { runs }
}

/**
 * Обратно: пайплайн (и его значения) → строка каталога. Нужно, когда прогон приходит не из формы: «Повторить»,
 * «Запустить с этим» на странице пайплайнов, «Увеличить это» из ленты ComfyUI. Сначала — строка, чьё значение модели
 * совпало; иначе первая строка, которая ведёт в этот пайплайн.
 */
export function choiceOf(tasks: Task[], pipelineId: string, values: Record<string, string | number> = {}): Required<TaskChoice> | null {
  let first: Required<TaskChoice> | null = null
  for (const t of tasks) {
    for (const m of t.models) {
      const ways: Array<[TaskTarget, string[]]> = [[m.target, []], ...m.toggles.map((g): [TaskTarget, string[]] => [g.target, [g.id]])]
      for (const [target, toggles] of ways) {
        if (target.pipelineId !== pipelineId) continue
        const c = { task: t.id, model: m.id, toggles }
        if (Object.entries(target.params).every(([k, v]) => values[k] !== undefined && String(values[k]) === v)) return c
        first ??= c
      }
    }
  }
  return first
}
