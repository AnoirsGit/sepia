// Каталог пайплайнов: читаем pipelines/<id>/pipeline.json и сверяем с графом workflow.api.json.
// Сломанный пайплайн не роняет сервер: он попадает в `problems`, остальные работают.
import { readdir, readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { TASKS, type CommandSpec, type Pipeline, type PipelineParam } from '../../shared/types.ts'
import { buildTasks, isDiskChoice, MODEL_PARAM } from '../../shared/tasks.ts'
import { checkValue } from './quote.ts'
import { familyFromName } from './families.ts'
import { NO_FAMILY_KINDS } from './models.ts'
import { AUDIO_EXT } from './media.ts'
import { COMMAND_ID } from './profiles.ts'

const paramSchema = z.object({
  name: z.string().min(1),
  type: z.enum(['text', 'image', 'video', 'int', 'seed', 'select', 'model', 'lora']),
  kind: z.enum(['diffusion', 'text_encoder', 'vae', 'upscale', 'seedvr2']).optional(),
  family: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional(),
  label: z.string(),
  node: z.string().min(1),
  input: z.string().min(1),
  required: z.boolean().optional(),
  default: z.union([z.string(), z.number()]).optional(),
  min: z.number().optional(),
  max: z.number().optional(),
  options: z.array(z.string()).optional(),
  compare: z.boolean().optional(),
  json: z.boolean().optional(),
  exampleFile: z.string().min(1).optional(),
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
  kind: z.enum(['image', 'video', 'audio', 'tool']),
  task: z.enum(TASKS).optional(),
  choices: z.array(z.union([diskChoiceSchema, modelChoiceSchema])).min(1).optional(),
  toggle: z.strictObject({ id: slug, label: z.string().min(1), hint: z.string().optional() }).optional(),
  group: z.object({ id: z.string().regex(/^[a-z0-9_-]{1,40}$/), label: z.string().optional(), order: z.number().int().optional() }).optional(),
  variant: z.string().min(1).max(40).optional(),
  params: z.array(paramSchema),
  each: z.object({ param: z.string(), max: z.number().int().positive() }).optional(),
  presets: z.array(presetSchema).optional(),
  lora: z.object({ family: z.string().regex(/^[a-z0-9_-]{1,40}$/), after: z.string().min(1) }).optional(),
  output: z.object({ node: z.string().min(1), input: z.string().min(1) }),
  runner: z.strictObject({ kind: z.literal('command'), argv: z.array(z.string()).min(1), ext: z.string().regex(/^[a-z0-9]{1,8}$/), card: z.boolean().optional() }).optional(),
  vramGb: z.number(),
  estSeconds: z.number(),
  estPerChar: z.number().positive().optional(),
  models: z.array(z.string()),
})

/** Граф ComfyUI в API-формате: номер ноды → нода. */
export type Workflow = Record<string, { class_type: string; inputs: Record<string, unknown>; _meta?: { title?: string } }>

export interface LoadedPipeline {
  pipeline: Pipeline
  workflow: Workflow
  command?: CommandSpec // прогон-команда клиента (шаг 9д): не из каталога, собран из самого прогона (profiles.ts)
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
  if (p.group && !p.variant) errors.push('group: у пайплайна из группы нужна подпись варианта (variant)')
  if (p.variant && !p.group) errors.push('variant: подпись варианта без группы (group)')
  if (p.each && !p.params.some((x) => x.name === p.each!.param)) {
    errors.push(`each: параметра «${p.each.param}» нет в списке параметров`)
  }
  // Шаг 9б: строки и звук — только у команды. В граф ComfyUI строка шага не подставляется, а звук его нодами sepia не собирает.
  if (eachIsText(p) && !p.runner) errors.push('each: строки текста подставляет в шаг только исполнитель «команда» (runner), граф ComfyUI их не получит')
  if (p.kind === 'audio' && !p.runner) errors.push('kind audio: звук делает только исполнитель «команда» (runner)')
  // Шаг 9г: секунды на знак — только у строк; у картинки знаков нет, и число молча пропало бы.
  if (p.estPerChar !== undefined && !eachIsText(p)) errors.push('estPerChar: секунды на знак — только у пайплайна со строками (each по параметру text)')
  errors.push(...checkChoices(p))
  return errors
}

/** Шаги — строки текста (шаг 9б): `each` по параметру `text`, элементы `items` — сами строки, а не имена файлов. */
export const eachIsText = (p: Pipeline | undefined): boolean => !!p?.each && p.params.find((x) => x.name === p.each!.param)?.type === 'text'

/** Заголовок единственной «ноды» пайплайна-команды: параметры адресуются `node: "job"`, `input` — имя поля в job.json. */
export const JOB_NODE = 'job'

/**
 * Граф-заглушка пайплайна-команды: одна нода `job` со входами — полями job.json. Так все проверки описания (параметры,
 * наборы, `each`, строки «Модель») работают для команды без второй копии, а параметр с чужой нодой — ошибка описания.
 */
export function jobNode(p: Pipeline): Workflow {
  const inputs: Record<string, unknown> = { [p.output.input]: null }
  for (const x of p.params) if (x.node === JOB_NODE) inputs[x.input] = null
  return { [JOB_NODE]: { class_type: 'sepia.job', inputs, _meta: { title: JOB_NODE } } }
}

/** Подстановки в argv: `{param:имя}`, `{out}`, `{job}`, `{work}`. Одна регулярка — и для проверки, и для подстановки. */
export const ARGV_SLOT = /\{([^{}]*)\}/g

/**
 * `{dir}` (шаг 9г) — абсолютный путь папки самого пайплайна. Пайплайн-команда из чужой папки (`MINE_PIPELINES_DIR`)
 * зовёт программу и свои файлы рядом с собой, не зная, где эта папка лежит на диске. Раскрывается один раз, при
 * загрузке, и только в `runner.argv`: остальные подстановки — дело шага, а `{dir}` от шага не зависит.
 */
export const DIR_SLOT = '{dir}'

/** Где в описании `{dir}` стоит не в argv: путь к полю, как в ошибках схемы (`params.1.default`). */
function dirOutsideArgv(value: unknown, path: string[] = []): string[] {
  if (typeof value === 'string') return value.includes(DIR_SLOT) ? [path.join('.') || 'корень'] : []
  if (Array.isArray(value)) return value.flatMap((v, i) => dirOutsideArgv(v, [...path, String(i)]))
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([k, v]) => (path.join('.') === 'runner' && k === 'argv' ? [] : dirOutsideArgv(v, [...path, k])))
  }
  return []
}

/**
 * Раскрыть `{dir}` в argv. `{dir}` вне argv — ошибка описания: путь папки — дело программы, а не значение параметра,
 * которое попало бы в запрос, в отпечаток и в форму. Папка с фигурными скобками в пути — тоже ошибка: после подстановки
 * скобки читались бы шагом как ещё одна подстановка, а она у шага — за один проход.
 */
export function withDir(p: Pipeline, dir: string): { pipeline: Pipeline; errors: string[] } {
  const errors = dirOutsideArgv(p).map((where) => `${where}: «${DIR_SLOT}» — только в runner.argv`)
  if (!p.runner || !p.runner.argv.some((a) => a.includes(DIR_SLOT))) return { pipeline: p, errors }
  if (/[{}]/.test(dir)) errors.push(`runner.argv: путь папки «${dir}» с фигурными скобками — «${DIR_SLOT}» раскрыть нельзя`)
  const argv = p.runner.argv.map((a) => a.replaceAll(DIR_SLOT, dir))
  return { pipeline: { ...p, runner: { ...p.runner, argv } }, errors }
}

/** Ошибки описания команды: подстановка, которой нет, или параметр, которого нет. Программа — по полному пути или из PATH. */
export function checkRunner(p: Pipeline): string[] {
  const errors: string[] = []
  const names = new Set(p.params.map((x) => x.name))
  for (const a of p.runner!.argv) {
    for (const m of a.matchAll(ARGV_SLOT)) {
      const slot = m[1]!
      if (slot === 'out' || slot === 'job' || slot === 'work') continue
      if (slot.startsWith('param:') && names.has(slot.slice(6))) continue
      errors.push(`runner.argv: «{${slot}}» — нет такой подстановки${slot.startsWith('param:') ? ` (параметра «${slot.slice(6)}» нет в списке)` : ''}`)
    }
  }
  if (!p.runner!.argv[0] || /\{[^{}]*\}/.test(p.runner!.argv[0])) errors.push('runner.argv: первым идёт сама программа, без подстановок')
  if (p.lora) errors.push('lora: свои LoRA встраиваются в граф ComfyUI, у команды графа нет')
  // Шаг 10: «карта не нужна» и «нужно N ГБ её памяти» вместе — враньё в одном из двух мест, и замка карты такой шаг не взял бы.
  if (p.runner!.card === false && p.vramGb > 0) errors.push(`runner.card: false — видеокарта не нужна, а vramGb — ${p.vramGb}: одно из двух неверно`)
  if (p.kind === 'audio' && !AUDIO_EXT.has(p.runner!.ext)) errors.push(`runner.ext: пайплайн звука пишет звук (${[...AUDIO_EXT].join(', ')}), а не «.${p.runner!.ext}»`)
  return errors
}

type RawPipeline = z.infer<typeof pipelineSchema>

/**
 * Пример значения (шаг 10): в описании — путь к файлу от папки пайплайна, наружу — сам текст. Так пример живёт в одном
 * месте, рядом с программой, которая его понимает, и своего адреса ему не нужно: он приходит вместе с каталогом. Нет
 * файла — нет примера: без кнопки «Вставить пример» пайплайн работает. Файл есть, а в параметр не годится — ошибка
 * описания: форма предлагала бы то, что сервер не примет.
 */
async function withExamples(raw: RawPipeline, dir: string): Promise<{ pipeline: Pipeline; errors: string[] }> {
  const errors: string[] = []
  const params: PipelineParam[] = []
  for (const { exampleFile, ...spec } of raw.params) {
    const at = `параметр «${spec.name}»`
    if (spec.json && spec.type !== 'text') errors.push(`${at}: json — только у параметра text`)
    if (exampleFile === undefined) { params.push(spec); continue }
    // Пример — только у JSON: файл читается с диска и уходит в каталог, и проверка «это JSON-объект» не даёт показать чужой.
    if (!spec.json) { errors.push(`${at}: exampleFile — только у параметра с json`); params.push(spec); continue }
    const text = await readFile(join(dir, exampleFile), 'utf8').catch(() => null)
    const err = text === null ? null : checkValue(spec, text, `${at}, exampleFile`)
    if (err) errors.push(err)
    params.push(text === null || err ? spec : { ...spec, example: text })
  }
  return { pipeline: { ...raw, params }, errors }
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
      if (name === COMMAND_ID) throw new Error('это имя занято командами клиента (POST /commands)')
      if (parsed.data.id !== name) throw new Error(`id «${parsed.data.id}» не совпадает с именем папки`)
      // `{dir}` (шаг 9г) — настоящий путь папки: абсолютный, даже если папка своих задана относительно, и без ссылок —
      // `..` в argv тогда ведёт туда же, куда его поведёт ядро.
      const home = await realpath(join(dir, name))
      const { pipeline: described, errors: exampleErrors } = await withExamples(parsed.data, home)
      const { pipeline, errors: dirErrors } = withDir(described, home)
      // Пайплайн-команда (шаг 9а) графа не имеет: вместо него — `job.json` шага, одна «нода» с заголовком `job`.
      const workflow = pipeline.runner ? jobNode(pipeline) : JSON.parse(await readFile(join(dir, name, 'workflow.api.json'), 'utf8')) as Workflow
      const errors = [...exampleErrors, ...dirErrors, ...checkAgainstWorkflow(pipeline, workflow), ...(pipeline.runner ? checkRunner(pipeline) : [])]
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
