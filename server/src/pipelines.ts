// Каталог пайплайнов: читаем pipelines/<id>/pipeline.json и сверяем с графом workflow.api.json.
// Сломанный пайплайн не роняет сервер: он попадает в `problems`, остальные работают.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { TASKS, type Pipeline } from '../../shared/types.ts'
import { buildTasks, isDiskChoice, MODEL_PARAM } from '../../shared/tasks.ts'
import { checkValue } from './quote.ts'
import { familyFromName } from './families.ts'
import { NO_FAMILY_KINDS } from './models.ts'
import { RELATIVE } from './retry.ts'

const paramSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['text', 'image', 'video', 'int', 'seed', 'select', 'model', 'lora']),
  kind: z.enum(['diffusion', 'text_encoder', 'vae', 'upscale', 'seedvr2']).optional(),
  family: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  label: z.string(),
  node: z.string().min(1),
  input: z.string().min(1),
  also: z.array(z.object({ node: z.string().min(1), input: z.string().min(1) })).optional(),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.string()).optional(),
  compare: z.boolean().optional(),
  hint: z.string().optional(),
})

const presetSchema = z.object({
  id: z.string().min(1),
  label: z.string(),
  hint: z.string().optional(),
  values: z.record(z.string(), z.union([z.string(), z.number()])),
})

const slug = z.string().regex(/^[a-z0-9_-]{1,40}$/)

// Строки «Модель» (шаг 6в). Строгие объекты: опечатка в ключе («valeu») — ошибка описания, а не тихо пропавшее значение.
const modelChoiceSchema = z.strictObject({ id: slug, label: z.string().min(1), hint: z.string(), value: z.string().min(1).optional() })
const diskChoiceSchema = z.strictObject({ disk: z.literal(true), notes: z.record(z.string(), z.string()).optional() })

export const pipelineSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  kind: z.enum(['image', 'video', 'tool']),
  task: z.enum(TASKS).optional(),
  choices: z.array(z.union([diskChoiceSchema, modelChoiceSchema])).min(1).optional(),
  toggle: z.strictObject({ id: slug, label: z.string().min(1), hint: z.string().optional() }).optional(),
  group: z.object({ id: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().optional(), order: z.number().int().optional() }).optional(),
  variant: z.string().min(1).max(40).optional(),
  params: z.array(paramSchema),
  each: z.object({ param: z.string(), max: z.number().int().positive() }).optional(),
  presets: z.array(presetSchema).optional(),
  // Ступеней немного: попыток на шаг три (шаг 13з), лишние ступени недостижимы и только путают.
  ladder: z.array(z.record(z.string(), z.union([z.string(), z.number()]))).max(5).optional(),
  lora: z.object({ family: z.string().regex(/^[a-z0-9_-]{1,40}$/), after: z.string().min(1) }).optional(),
  output: z.object({ node: z.string().min(1), input: z.string().min(1) }),
  vramGb: z.number(),
  estSeconds: z.number(),
  models: z.array(z.string()),
})

/** Граф ComfyUI в API-формате: номер ноды → нода. */
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

export interface LoadedPipeline {
  pipeline: Pipeline
  workflow: Workflow
}

export interface Catalog {
  items: Map<string, LoadedPipeline>
  problems: string[] // по-русски, по одной строке на сломанный пайплайн
}

/** Ошибки сверки описания с графом; пусто — всё сходится. */
export function checkAgainstWorkflow(p: Pipeline, wf: Workflow): string[] {
  const errors: string[] = []
  const titles = new Map<string, Workflow[string]>()
  for (const node of Object.values(wf)) if (node._meta?.title) titles.set(node._meta.title, node)
  for (const param of p.params) {
    const node = titles.get(param.node)
    if (!node) errors.push(`параметр «${param.name}»: в графе нет ноды с заголовком «${param.node}»`)
    else if (!(param.input in node.inputs)) errors.push(`параметр «${param.name}»: у ноды «${param.node}» нет входа «${param.input}»`)
    for (const more of param.also ?? []) {
      const other = titles.get(more.node)
      if (!other) errors.push(`параметр «${param.name}», also: в графе нет ноды с заголовком «${more.node}»`)
      else if (!(more.input in other.inputs)) errors.push(`параметр «${param.name}», also: у ноды «${more.node}» нет входа «${more.input}»`)
    }
  }
  const out = titles.get(p.output.node)
  if (!out) errors.push(`output: в графе нет ноды с заголовком «${p.output.node}»`)
  else if (!(p.output.input in out.inputs)) errors.push(`output: у ноды «${p.output.node}» нет входа «${p.output.input}»`)
  if (p.lora && !titles.has(p.lora.after)) errors.push(`lora: в графе нет ноды «${p.lora.after}», после которой встраивать`)
  // Наборы: id не повторяются, ключи — настоящие параметры, значения годны для этих параметров.
  const seen = new Set<string>()
  for (const preset of p.presets ?? []) {
    if (seen.has(preset.id)) errors.push(`набор «${preset.id}» объявлен дважды`)
    seen.add(preset.id)
    for (const [key, value] of Object.entries(preset.values)) {
      const spec = p.params.find((x) => x.name === key)
      if (!spec) errors.push(`набор «${preset.id}»: параметра «${key}» нет в пайплайне`)
      else if (spec.type === 'image' || spec.type === 'video') errors.push(`набор «${preset.id}»: файловый параметр «${key}» набором не задаётся`)
      else {
        const err = checkValue(spec, value, `набор «${preset.id}», «${key}»`)
        if (err) errors.push(err)
      }
    }
  }
  errors.push(...checkLadder(p))
  if (p.group && !p.variant) errors.push('group: у пайплайна из группы нужна подпись варианта (variant)')
  if (p.variant && !p.group) errors.push('variant: подпись варианта без группы (group)')
  if (p.each && !p.params.some((x) => x.name === p.each!.param)) {
    errors.push(`each: параметра «${p.each.param}» нет в списке параметров`)
  }
  errors.push(...checkChoices(p))
  return errors
}

/**
 * Лестница повторов (шаг 13з): как наборы — ключи настоящие параметры, значения годны для них. Процент — только у целого
 * параметра со значением по умолчанию: ему нужно, от чего считать. Пустая ступень — повтор «полегче», который не легче.
 */
export function checkLadder(p: Pipeline): string[] {
  const errors: string[] = []
  ;(p.ladder ?? []).forEach((rung, i) => {
    const at = `ladder, ступень ${i + 1}`
    if (!Object.keys(rung).length) errors.push(`${at}: пустая — повтор с ней ничем не легче`)
    for (const [key, value] of Object.entries(rung)) {
      const spec = p.params.find((x) => x.name === key)
      if (!spec) { errors.push(`${at}: параметра «${key}» нет в пайплайне`); continue }
      if (spec.type === 'image' || spec.type === 'video') { errors.push(`${at}: файловый параметр «${key}» ступенью не задаётся`); continue }
      const rel = typeof value === 'string' ? RELATIVE.exec(value) : null
      if (rel) {
        if (spec.type !== 'int' || typeof spec.default !== 'number') errors.push(`${at}: процент («${value}») — только у целого параметра со значением по умолчанию, а у «${key}» вид ${spec.type}${spec.default === undefined ? ' без значения по умолчанию' : ''}`)
        else if (Number(rel[1]) <= -100) errors.push(`${at}: «${key}» ${value} — от параметра ничего не останется`)
        continue
      }
      const err = checkValue(spec, value, `${at}, «${key}»`)
      if (err) errors.push(err)
    }
  })
  return errors
}

/** Семейство значения по одному имени, как у файлов моделей: первая папка пути, в корне — догадка по имени. */
const familyOfValue = (v: string): string | null => (v.includes('/') ? v.split('/')[0]! : familyFromName(v))

/**
 * Задача и строки «Модель» (шаг 6в). Здесь держится «модель чужого семейства в форму не попадёт»: строка ведёт в тот
 * пайплайн, который её объявил, а её значение должно подходить его параметру `model` — семейством и форматом.
 */
export function checkChoices(p: Pipeline): string[] {
  const errors: string[] = []
  if (!p.task) {
    if (p.choices) errors.push('choices: строки «Модель» без задачи (task)')
    if (p.toggle) errors.push('toggle: галочка без задачи (task)')
    return errors
  }
  const choices = p.choices ?? []
  if (!choices.length) return ['task: у задачи нужна хотя бы одна строка «Модель» (choices)']
  const prm = p.params.find((x) => x.name === MODEL_PARAM && x.type === 'model')
  const seen = new Set<string>()
  for (const c of choices) {
    if (isDiskChoice(c)) {
      if (seen.has('<disk>')) errors.push('choices: «с диска» объявлено дважды')
      seen.add('<disk>')
      if (!prm?.kind) errors.push(`choices: «с диска» нужен параметр «${MODEL_PARAM}» типа model с видом (kind)`)
      else if (!NO_FAMILY_KINDS.includes(prm.kind)) errors.push(`choices: «с диска» — только для видов без семейств (${NO_FAMILY_KINDS.join(', ')}), а у «${MODEL_PARAM}» вид «${prm.kind}»: файлы других семейств попали бы в форму`)
      continue
    }
    const at = `choices «${c.id}»`
    if (seen.has(c.id)) errors.push(`${at}: ключ повторяется`)
    seen.add(c.id)
    if (c.value === undefined) {
      if (choices.length > 1) errors.push(`${at}: без значения (value) строка может быть только одна — иначе строки ничем не отличались бы`)
      continue
    }
    if (!prm) { errors.push(`${at}: значение есть, а параметра «${MODEL_PARAM}» типа model у пайплайна нет`); continue }
    const err = checkValue(prm, c.value, at)
    if (err) errors.push(err)
    const fam = familyOfValue(c.value)
    if (prm.family && fam && fam !== prm.family) errors.push(`${at}: «${c.value}» — файл семейства «${fam}», а параметру «${MODEL_PARAM}» нужно «${prm.family}»`)
    // Формат — по значению по умолчанию, как в форме: загрузчик GGUF не откроет .safetensors и наоборот.
    const def = String(prm.default ?? '').toLowerCase()
    if (prm.kind === 'diffusion' && def && def.endsWith('.gguf') !== c.value.toLowerCase().endsWith('.gguf')) errors.push(`${at}: «${c.value}» — не тот формат: загрузчик ждёт ${def.endsWith('.gguf') ? '.gguf' : '.safetensors'}`)
  }
  // Несколько строк одного пайплайна сравниваются одним прогоном по параметру модели (`vary`), а сервер сравнивает только `compare`.
  if ((choices.length > 1 || choices.some(isDiskChoice)) && prm && !prm.compare) errors.push(`choices: строк несколько, а параметр «${MODEL_PARAM}» без compare — сравнить их одним прогоном нельзя`)
  return errors
}

async function loadDir(dir: string, optional: boolean): Promise<Catalog> {
  const catalog: Catalog = { items: new Map(), problems: [] }
  let names: string[]
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => d.name).sort()
  } catch {
    if (!optional) catalog.problems.push(`папка пайплайнов не читается: ${dir}`)
    return catalog
  }
  for (const name of names) {
    try {
      const raw = JSON.parse(await readFile(join(dir, name, 'pipeline.json'), 'utf8'))
      const parsed = pipelineSchema.safeParse(raw)
      if (!parsed.success) {
        const why = parsed.error.issues.map((i) => `${i.path.join('.') || 'корень'}: ${i.message}`).join('; ')
        throw new Error(`описание не подходит под тип Pipeline (${why})`)
      }
      const pipeline: Pipeline = parsed.data
      if (pipeline.id !== name) throw new Error(`id «${pipeline.id}» не совпадает с именем папки`)
      const workflow = JSON.parse(await readFile(join(dir, name, 'workflow.api.json'), 'utf8')) as Workflow
      const errors = checkAgainstWorkflow(pipeline, workflow)
      if (errors.length) throw new Error(errors.join('; '))
      catalog.items.set(name, { pipeline, workflow })
    } catch (e) {
      catalog.problems.push(`пайплайн «${name}» пропущен: ${e instanceof Error ? e.message : String(e)}`)
    }
  }
  return catalog
}

/**
 * Каталог из двух источников: `dir` — встроенные (репозиторий), `mineDir` — свои, импортированные (вне git,
 * решение 8 дизайна 02.12). Нет папки своих — не ошибка. При совпадении id побеждает свой, если он целый;
 * сломанный свой не прячет встроенный.
 */
export async function loadPipelines(dir: string, mineDir?: string): Promise<Catalog> {
  const catalog = await loadDir(dir, false)
  if (!mineDir) return withTaskProblems(catalog)
  const mine = await loadDir(mineDir, true)
  for (const [id, item] of mine.items) catalog.items.set(id, item)
  catalog.problems.push(...mine.problems)
  return withTaskProblems(catalog)
}

/** Нестыковки между пайплайнами в каталоге задач (одна модель у двух пайплайнов, галочка без базового) — в общий список. */
function withTaskProblems(catalog: Catalog): Catalog {
  const { problems } = buildTasks([...catalog.items.values()].map((x) => x.pipeline))
  catalog.problems.push(...problems.map((x) => `каталог задач: ${x}`))
  return catalog
}
