// Оценка до запуска — вид нулевого шага: секунды берём из описания пайплайна (basis 'manifest').
import { createHash } from 'node:crypto'
import { validateLoras } from './loras.ts'
import { validateSave } from './naming.ts'
import { MAX_TEXT } from './nodes.ts'
import type { FsMeta } from './fsitems.ts'
import type { Root } from './roots.ts'
import type { NewRun, Pipeline, PipelineParam, Quote, Vary } from '../../shared/types.ts'

/** JSON с отсортированными ключами: одинаковые параметры дают одинаковую строку, а значит и хэш. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>
    return `{${Object.keys(obj).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`
  }
  return JSON.stringify(value)
}

/** Проверка файла модели на диске; текст ошибки или null. Её даёт слой с диском (`checkModelValue`). Так же устроена проверка LoRA (`checkLoraValue`). */
export type ModelCheck = (spec: PipelineParam, value: string, label: string) => string | null

const VARY_MIN = 2
const VARY_MAX = 12

/** Подходит ли значение под параметр; текст ошибки или null. Общая проверка для params и для vary.values. */
export function checkValue(spec: PipelineParam, value: unknown, label: string, models?: ModelCheck, loras?: ModelCheck): string | null {
  if (spec.type === 'int' || spec.type === 'seed') {
    if (typeof value !== 'number' || !Number.isInteger(value)) return `${label} должно быть целым числом`
    if (spec.min !== undefined && value < spec.min) return `${label} меньше ${spec.min}`
    if (spec.max !== undefined && value > spec.max) return `${label} больше ${spec.max}`
    return null
  }
  if (typeof value !== 'string') return `${label} должно быть строкой`
  // Предел — только явный `max` описания: промпты графов до шага 9б длины не знали, и без слова владельца это не меняется.
  if (spec.type === 'text') return (spec.max === undefined ? null : tooLong(value, spec.max, label)) ?? (spec.json ? notJson(value, label) : null)
  if (spec.type === 'model') return models ? models(spec, value, label) : null // файл на диске: проверка у слоя с диском
  if (spec.type === 'lora') return loras ? loras(spec, value, label) : null
  if (spec.type === 'select' && !spec.options?.includes(value)) return `${label}: значение «${value}» не из списка (${spec.options?.join(', ')})`
  return null
}

/** Сравнение наборов: значения — id наборов этого пайплайна. */
function validatePresetVary(p: Pipeline, vary: Vary): string[] {
  if (!p.presets?.length) return ['vary: у этого пайплайна нет наборов (preset)']
  if (!Array.isArray(vary.values)) return ['vary.values должен быть списком']
  const errors: string[] = []
  if (vary.values.length < VARY_MIN || vary.values.length > VARY_MAX) errors.push(`vary: значений должно быть от ${VARY_MIN} до ${VARY_MAX}, а их ${vary.values.length}`)
  if (new Set(vary.values).size !== vary.values.length) errors.push('vary: значения повторяются')
  for (const v of vary.values) if (!p.presets.some((x) => x.id === v)) errors.push(`vary: нет набора «${v}» (есть: ${p.presets.map((x) => x.id).join(', ')})`)
  return errors
}

/** Даёт ли набор значение параметру: выбранный в params.preset или каждый из сравниваемых. */
function presetSupplies(p: Pipeline, req: NewRun, name: string): boolean {
  const has = (id: unknown) => p.presets?.find((x) => x.id === id)?.values[name] !== undefined
  const chosen = req.params?.preset
  if (chosen !== undefined && has(chosen)) return true
  const vary = req.vary
  return !!vary && vary.param === 'preset' && Array.isArray(vary.values) && vary.values.length > 0 && vary.values.every(has)
}

/** Ошибки сравнения вариантов; пусто — vary годен. */
function validateVary(p: Pipeline, vary: Vary, models?: ModelCheck, loras?: ModelCheck): string[] {
  if (vary.param === 'preset') return validatePresetVary(p, vary)
  const spec = p.params.find((x) => x.name === vary.param)
  if (!spec) return [`vary: в пайплайне нет параметра «${vary.param}»`]
  if (!(spec.type === 'select' || spec.type === 'model' || spec.type === 'lora' || spec.type === 'int' || spec.type === 'seed' || spec.compare)) {
    return [`vary: параметр «${vary.param}» нельзя сравнивать (нужен select, int, seed или compare)`]
  }
  if (!Array.isArray(vary.values)) return ['vary.values должен быть списком']
  const errors: string[] = []
  if (vary.values.length < VARY_MIN || vary.values.length > VARY_MAX) errors.push(`vary: значений должно быть от ${VARY_MIN} до ${VARY_MAX}, а их ${vary.values.length}`)
  if (new Set(vary.values).size !== vary.values.length) errors.push('vary: значения повторяются')
  for (const v of vary.values) {
    const err = checkValue(spec, v, `vary: «${vary.param}»`, models, loras)
    if (err) errors.push(err)
  }
  return errors
}

/** Длина в знаках, а не в единицах UTF-16: эмодзи — один знак, как его видит человек (шаг 9б). */
function tooLong(value: string, max: number, label: string): string | null {
  const n = [...value].length
  return n > max ? `${label}: знаков ${n}, а можно не больше ${max}` : null
}

/**
 * Значение — JSON-объект строкой (шаг 10). Путь к файлу, ключ программы, список и число сюда не подходят: до программы
 * доходит только само описание. Что внутри объекта, sepia не разбирает — это проверяет программа, которой он предназначен.
 * Слова разборщика оставлены: в них место ошибки (`position N`), а искать её в длинном описании глазами долго.
 */
function notJson(value: string, label: string): string | null {
  let parsed: unknown
  try { parsed = JSON.parse(value) } catch (e) { return `${label} — не JSON: ${(e as Error).message}` }
  return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? null : `${label} — не JSON-объект: нужно описание в фигурных скобках`
}

/**
 * Строки текста (шаг 9б): у `each` по параметру `text` элементы `items` — сами строки. Каждая — текст, не пустой и не
 * длиннее предела параметра; номер — с единицы, как его видит человек. Сколько строк можно — `each.max`, ниже.
 */
function checkLines(spec: PipelineParam, items: unknown[]): string[] {
  const errors: string[] = []
  items.forEach((v, i) => {
    const label = `строка ${i + 1}`
    if (typeof v !== 'string') errors.push(`${label} — не текст`)
    else if (v.trim() === '') errors.push(`${label} пустая`)
    else {
      // Строка шага — новый вход, у неё предел есть всегда: без `max` — MAX_TEXT, как у правок нод.
      const err = tooLong(v, spec.max ?? MAX_TEXT, label) ?? (spec.json ? notJson(v, label) : null)
      if (err) errors.push(err)
    }
  })
  return errors
}

/** Список ошибок проверки параметров по описанию пайплайна; пусто — параметры годны. */
export function validateParams(p: Pipeline, req: NewRun, opts: { loraFamily?: (name: string) => string | undefined; models?: ModelCheck; loras?: ModelCheck; roots?: Root[] } = {}): string[] {
  const errors: string[] = []
  const params = req.params ?? {}
  const items = req.items ?? []
  const known = new Set(p.params.map((x) => x.name))
  for (const key of Object.keys(params)) if (!known.has(key) && !(key === 'preset' && p.presets?.length)) errors.push(`лишний параметр «${key}»`)
  if (params.preset !== undefined && p.presets?.length && !p.presets.some((x) => x.id === params.preset)) {
    errors.push(`набор «${params.preset}» не найден (есть: ${p.presets.map((x) => x.id).join(', ')})`)
  }

  errors.push(...validateSave(req.save, opts.roots))
  errors.push(...validateLoras(p.lora, req.loras, opts.loraFamily))
  const vary = req.vary
  if (vary) errors.push(...validateVary(p, vary, opts.models, opts.loras))

  for (const spec of p.params) {
    const isEach = p.each?.param === spec.name
    const value = params[spec.name]
    // Параметр `each` задаётся списком items, а варьируемый — списком vary.values: отдельного значения не требуем.
    if (value === undefined || value === '') {
      if (spec.required && !(isEach && items.length > 0) && vary?.param !== spec.name && !presetSupplies(p, req, spec.name)) errors.push(`нет обязательного параметра «${spec.name}» (${spec.label})`)
      continue
    }
    const err = checkValue(spec, value, `«${spec.name}»`, opts.models, opts.loras)
    if (err) errors.push(err)
  }
  const each = p.each ? p.params.find((x) => x.name === p.each!.param) : undefined
  if (each?.type === 'text') errors.push(...checkLines(each, items))
  if (p.each && items.length > p.each.max) errors.push(`${each?.type === 'text' ? 'строк' : 'шагов'} ${items.length}, а в этом пайплайне не больше ${p.each.max}`)
  return errors
}

/** Оценка без лимита: цену считает этот файл, а с каким лимитом её сравнивать, знает тот, кто отвечает на запрос. */
export type Price = Omit<Quote, 'budget' | 'wallSeconds'>

/**
 * `fsMeta` — размер и время правки входов с этого ПК: заменили файл — хеш другой, и согласие на цену не подойдёт.
 * `graph` — отпечаток графа пайплайна (шаг 5): поправили граф — хеш другой. Секунды здесь — из описания пайплайна;
 * оценку по своей истории поверх этого считает `estimate.ts`.
 */
export function makeQuote(p: Pipeline, req: NewRun, fsMeta?: FsMeta, graph?: string): Price {
  // Шагов «файлы × варианты»: шаг seq = i × V + v + 1 (docs/architecture.md, «База»).
  const steps = Math.max(1, req.items?.length ?? 0) * (req.vary?.values.length ?? 1)
  const seconds = p.estSeconds * steps
  const paramsHash = createHash('sha256')
    .update(canonical({ pipelineId: p.id, params: req.params ?? {}, items: req.items ?? [], ...(req.vary ? { vary: req.vary } : {}), ...(req.save ? { save: req.save } : {}), ...(req.loras?.length ? { loras: req.loras } : {}), ...(req.nodes && Object.keys(req.nodes).length ? { nodes: req.nodes } : {}), ...(fsMeta && Object.keys(fsMeta).length ? { fs: fsMeta } : {}), ...(graph ? { graph } : {}) }))
    .digest('hex')
  return { credits: seconds, seconds, steps, basis: 'manifest', samples: 0, paramsHash }
}
