import type { LoraFile, LoraUse, Pipeline, PipelineParam } from '@contract'
import { defaultValues, type Draft } from './request'
import { valueFits } from './models'

export const MAX_LORAS = 6
export const STRENGTH_MIN = -2
export const STRENGTH_MAX = 2

export const clampStrength = (v: number): number => {
  if (Number.isNaN(v)) return 1
  return Math.max(STRENGTH_MIN, Math.min(STRENGTH_MAX, Math.round(v * 20) / 20)) // шаг 0,05
}

/** Добавить LoRA с силой 1; повтор и больше шести — не добавляем. */
export function addLora(list: LoraUse[], name: string): LoraUse[] {
  if (list.length >= MAX_LORAS || list.some((l) => l.name === name)) return list
  return [...list, { name, strength: 1 }]
}
export const setStrength = (list: LoraUse[], name: string, v: number): LoraUse[] => list.map((l) => (l.name === name ? { ...l, strength: clampStrength(v) } : l))
export const removeLora = (list: LoraUse[], name: string): LoraUse[] => list.filter((l) => l.name !== name)

/** Имя файла без папки и расширения: `qwen/anime.safetensors` → `anime`. */
export const loraBase = (name: string): string => (name.split('/').pop() ?? name).replace(/\.safetensors$/i, '')
export const loraLabel = (f: Pick<LoraFile, 'name' | 'title'>): string => f.title?.trim() || loraBase(f.name)

/** Триггер в подсказку: через запятую, без повтора. */
export function appendTrigger(prompt: string, word: string): string {
  const p = prompt.trim()
  if (!word.trim() || p.toLowerCase().includes(word.trim().toLowerCase())) return prompt
  if (!p) return word.trim()
  return `${p.replace(/[,\s]+$/, '')}, ${word.trim()}`
}

/** Можно ли принять файл как LoRA. Только .safetensors: в .ckpt и .pt при загрузке может лежать исполняемый код. */
export function checkLoraFile(name: string): string | null {
  if (/\.safetensors$/i.test(name)) return null
  if (/\.(ckpt|pt|pth|bin)$/i.test(name)) return 'Такие файлы (.ckpt, .pt) при загрузке могут выполнить чужой код, поэтому sepia их не берёт. Нужен файл .safetensors — он хранит только данные.'
  return 'Нужен файл .safetensors.'
}

/** Ссылка похожа на Hugging Face или Civitai. */
export const looksLikeLoraLink = (u: string): boolean => /^https:\/\/(huggingface\.co|civitai\.com)\//i.test(u.trim())

export const sizeText = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1).replace('.', ',')} ГБ` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} МБ` : `${Math.max(1, Math.round(bytes / 1e3))} КБ`)

/** Подпись семейства: из списка пайплайнов, иначе сам id. */
export const familyName = (families: Array<{ id: string; label: string }>, id: string): string => families.find((f) => f.id === id)?.label ?? (id || 'без семейства')

/** Подпись источника семейства — для маленького текста и подсказки. */
export const sourceText = (s: LoraFile['familySource']): string => (s === 'manual' ? 'выбрано вручную' : s === 'file' ? 'записано в файле' : 'по папке')

/** Пайплайны, на которых эта LoRA запустится: те, чьё `lora.family` совпадает с её семейством. */
export const pipelinesForFamily = (pipelines: Pipeline[], family: string): Pipeline[] => pipelines.filter((p) => p.lora?.family === family)

/**
 * Черновик для другого пайплайна («Открыть в Krea 2»): общие поля (то же имя и тип, для списка — значение в вариантах)
 * и загруженные файлы остаются, в том числе подсказка; стиль и сравнение не переносятся — у другого пайплайна свои.
 * LoRA: выбранная и те из прежних, что подходят и новому семейству (`familyOf` — их семейство по списку).
 */
/** Общие поля двух пайплайнов: то же имя и тип; select — только если такое значение есть в вариантах нового. Файлы идут вместе. */
/**
 * Значения `model` и `lora` не переезжают, если не подходят параметру нового пайплайна: другое семейство (файл Krea 2 в
 * форме Qwen) или не тот формат (.safetensors у загрузчика GGUF) — иначе прогон упал бы в ComfyUI. Тогда остаётся значение
 * по умолчанию. `familyOf` — семейство файла по спискам с диска; без него — догадка по папке и имени.
 */
export function carryFields(from: Pipeline, to: Pipeline, d: Draft, familyOf?: (param: PipelineParam, value: string) => string | null | undefined): Pick<Draft, 'values' | 'uploads'> {
  const values: Draft['values'] = {}
  const uploads: Draft['uploads'] = {}
  for (const prm of to.params) {
    const old = from.params.find((x) => x.name === prm.name && x.type === prm.type)
    if (!old) continue
    const v = d.values[prm.name]
    const fits = prm.type === 'model' || prm.type === 'lora' ? valueFits(prm, v, familyOf && ((x) => familyOf(prm, x))) : true
    if (v !== undefined && fits && !(prm.type === 'select' && !prm.options?.includes(String(v)))) values[prm.name] = v
    if (d.uploads[prm.name]) uploads[prm.name] = d.uploads[prm.name]!
  }
  return { values: { ...defaultValues(to), ...values }, uploads }
}

export function carryDraft(from: Pipeline, to: Pipeline, d: Draft, lora: string, familyOf: (name: string) => string | undefined): Draft {
  const { values, uploads } = carryFields(from, to, d)
  let loras: LoraUse[] = d.loras.filter((l) => l.name !== lora && familyOf(l.name) === to.lora?.family)
  loras = addLora(loras, lora)
  return { ...d, values, uploads, vary: null, preset: null, loras, nodes: {} }
}
