// Литералы графа: показать то, что влияет на результат, проверить правки запроса и применить их к графу.
// Безопасность: правятся только УЖЕ существующие литеральные входы существующих нод — новых нод, связей и кода нет.
import type { NodeEdits, NodeGroup, NodeInput, NodeValue, PipelineNodes } from '../../shared/types.ts'
import type { LoadedPipeline } from './pipelines.ts'
import { classify, GROUP_LABELS, GROUP_ORDER } from './influence.ts'
import type { InputSpec, ObjectInfo } from './objectinfo.ts'

const MAX_EDITS = 200
const MAX_TEXT = 10_000
/** Входы, куда нельзя писать из запроса ни при каком типе: пути, префиксы файлов, код, адреса. */
const FORBIDDEN_INPUT = /filename_prefix|path|file|dir|folder|code|expr|script|url/i

const isLink = (v: unknown) => Array.isArray(v)
const isLiteral = (v: unknown): v is NodeValue => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

/** Тип по значению, записанному в графе — когда у ComfyUI спросить не удалось. */
function guess(v: NodeValue): InputSpec {
  return typeof v === 'boolean' ? { type: 'bool' } : typeof v === 'number' ? { type: 'float' } : { type: 'text' }
}

/** Параметр пайплайна, который уже задаёт этот вход: ключ `нода\0вход` → имя параметра. */
function curatedMap(lp: LoadedPipeline): Map<string, string> {
  const m = new Map<string, string>()
  for (const p of lp.pipeline.params) {
    m.set(`${p.node}\0${p.input}`, p.name)
    for (const more of p.also ?? []) m.set(`${more.node}\0${more.input}`, p.name) // тот же параметр задаёт и этот вход (шаг 13з)
  }
  return m
}

const titleOf = (id: string, n: LoadedPipeline['workflow'][string]) => n._meta?.title ?? n.class_type

/** Какие классы нод нужно знать у ComfyUI, чтобы описать входы пайплайна. */
export const classesOf = (lp: LoadedPipeline): string[] => [...new Set(Object.values(lp.workflow).map((n) => n.class_type))]

function sortedIds(lp: LoadedPipeline): string[] {
  return Object.keys(lp.workflow).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
}

/** Входы графа по группам. Скрытое (не влияющее) — только при `all`, группой «Остальное». */
export function listNodeInputs(lp: LoadedPipeline, info: ObjectInfo, all: boolean): PipelineNodes {
  const curated = curatedMap(lp)
  const out = lp.pipeline.output
  const byGroup = new Map<string, NodeInput[]>()
  let typed = true
  for (const id of sortedIds(lp)) {
    const node = lp.workflow[id]!
    const title = titleOf(id, node)
    for (const [input, value] of Object.entries(node.inputs)) {
      if (isLink(value) || !isLiteral(value)) continue
      if (title === out.node && input === out.input) continue // префикс имени результата ставит sepia
      const inf = classify(node.class_type, input)
      if (!inf && !all) continue
      const spec = info.lookup(node.class_type, input)
      if (!spec) typed = false
      const s = spec ?? guess(value)
      const item: NodeInput = {
        nodeId: id, title, classType: node.class_type, input, value, type: s.type, typed: !!spec,
        ...(s.options ? { options: s.options } : {}), ...(s.min !== undefined ? { min: s.min } : {}), ...(s.max !== undefined ? { max: s.max } : {}), ...(s.step !== undefined ? { step: s.step } : {}),
        ...(inf?.kind ? { kind: inf.kind } : {}),
      }
      const by = curated.get(`${title}\0${input}`)
      if (by) item.curatedBy = by
      const g = inf?.group ?? 'other'
      byGroup.set(g, [...(byGroup.get(g) ?? []), item])
    }
  }
  const groups: NodeGroup[] = GROUP_ORDER.filter((g) => byGroup.has(g)).map((g) => ({ id: g, label: GROUP_LABELS[g], inputs: byGroup.get(g)! }))
  return { groups, typed }
}

function checkAgainst(spec: InputSpec, value: NodeValue, label: string): string | null {
  switch (spec.type) {
    case 'bool': return typeof value === 'boolean' ? null : `${label}: нужен переключатель (да/нет)`
    case 'text': return typeof value === 'string' ? null : `${label}: нужен текст`
    case 'select': return typeof value === 'string' && spec.options?.includes(value) ? null : `${label}: значение «${String(value)}» не из списка ComfyUI`
    case 'int':
    case 'float': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${label}: нужно число`
      if (spec.type === 'int' && !Number.isInteger(value)) return `${label}: нужно целое число`
      if (spec.min !== undefined && value < spec.min) return `${label}: меньше ${spec.min}`
      if (spec.max !== undefined && value > spec.max) return `${label}: больше ${spec.max}`
      return null
    }
  }
}

/**
 * Ошибки правок `nodes`; пусто — их можно применять. Правила:
 * - нода и вход уже есть в графе и сейчас литерал (не связь); вход, который sepia ставит сама (префикс результата), не трогаем;
 * - вход, который уже задаёт параметр пайплайна, менять здесь нельзя: конфликт отклоняется, правьте параметр;
 * - значение проверяется по типу и вариантам ComfyUI (кэш `info`); если их нет — по типу значения в графе, и то лишь
 *   для групп, где свободное значение безопасно (числа и переключатели; текст — только в промптах); имена файлов
 *   без списка ComfyUI не принимаются.
 */
export function validateNodes(lp: LoadedPipeline, nodes: unknown, info: ObjectInfo): string[] {
  if (nodes === undefined) return []
  if (typeof nodes !== 'object' || nodes === null || Array.isArray(nodes)) return ['nodes должен быть объектом { номер ноды: { вход: значение } }']
  const curated = curatedMap(lp)
  const out = lp.pipeline.output
  const errors: string[] = []
  let count = 0
  for (const [id, edits] of Object.entries(nodes as Record<string, unknown>)) {
    const node = Object.hasOwn(lp.workflow, id) ? lp.workflow[id] : undefined
    if (!node) { errors.push(`nodes: в графе нет ноды «${id}»`); continue }
    if (typeof edits !== 'object' || edits === null || Array.isArray(edits)) { errors.push(`nodes[${id}] должен быть объектом`); continue }
    const title = titleOf(id, node)
    for (const [input, value] of Object.entries(edits as Record<string, unknown>)) {
      const label = `нода «${title}» (${id}), вход «${input}»`
      if (++count > MAX_EDITS) { errors.push(`nodes: правок больше ${MAX_EDITS}`); return errors }
      const orig = Object.hasOwn(node.inputs, input) ? node.inputs[input] : undefined
      if (orig === undefined) { errors.push(`${label}: такого входа нет`); continue }
      if (isLink(orig)) { errors.push(`${label}: это связь с другой нодой, её менять нельзя`); continue }
      if (!isLiteral(orig)) { errors.push(`${label}: не литерал`); continue }
      if (title === out.node && input === out.input) { errors.push(`${label}: имя результата задаёт sepia`); continue }
      const by = curated.get(`${title}\0${input}`)
      if (by) { errors.push(`${label}: его уже задаёт параметр «${by}», меняйте параметр`); continue }
      if (!isLiteral(value)) { errors.push(`${label}: значение — число, текст или да/нет`); continue }
      if (FORBIDDEN_INPUT.test(input)) { errors.push(`${label}: пути, имена файлов, код и адреса из запроса не принимаются`); continue }
      const spec = info.lookup(node.class_type, input)
      // Свободный текст — только в промптах и с потолком длины: иначе любой STRING-вход (путь, префикс чужого шага, код) берёт что угодно.
      if (typeof value === 'string' && (spec ? spec.type === 'text' : typeof orig === 'string')) {
        if (classify(node.class_type, input)?.group !== 'prompts') { errors.push(`${label}: свободный текст можно задавать только в промптах`); continue }
        if (value.length > MAX_TEXT) { errors.push(`${label}: текст длиннее ${MAX_TEXT} знаков`); continue }
      }
      if (spec) { const e = checkAgainst(spec, value, label); if (e) errors.push(e); continue }
      // ComfyUI про этот класс не отвечал и кэша нет: свободно — только безопасное и по типу значения в графе.
      const inf = classify(node.class_type, input)
      const free = typeof orig === 'string' ? inf?.group === 'prompts' : !!inf || false
      if (!free) { errors.push(`${label}: без списка вариантов от ComfyUI это значение менять нельзя (запустите ComfyUI и откройте ноды пайплайна)`); continue }
      const e = checkAgainst(guess(orig), value, label)
      if (e) errors.push(e)
    }
  }
  return errors
}

/** Применить правки к копии графа — последними, после параметров, пресетов и LoRA. Число, записанное строкой, становится числом, если в графе стояло число. */
export function applyNodes(wf: LoadedPipeline['workflow'], nodes: NodeEdits | undefined): void {
  if (!nodes) return
  for (const [id, edits] of Object.entries(nodes)) {
    const node = wf[id]
    if (!node) continue
    for (const [input, v] of Object.entries(edits)) {
      if (!Object.hasOwn(node.inputs, input)) continue
      node.inputs[input] = typeof node.inputs[input] === 'number' && typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : v
    }
  }
}
