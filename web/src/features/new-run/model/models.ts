import type { LoraFile, ModelFile, PipelineParam } from '@contract'
import { familyOfName } from '@/shared/lib/family'
import { sizeText } from './loras'

/**
 * Расширения, которые принимает загрузчик параметра. Сервер знает класс ноды; интерфейс — только описание
 * пайплайна, поэтому берёт расширение значения по умолчанию: .gguf у UnetLoaderGGUF (Qwen), у UNETLoader — .safetensors.
 * null — правила нет (кодировщики, VAE, LoRA).
 */
export function paramExts(param: Pick<PipelineParam, 'type' | 'kind' | 'default'>): string[] | null {
  if (param.type !== 'model' || param.kind !== 'diffusion') return null
  const d = String(param.default ?? '').toLowerCase()
  if (d.endsWith('.gguf')) return ['.gguf']
  return d ? ['.safetensors', '.sft', '.pt'] : null
}

/** Подходит ли файл параметру по формату. */
export const extFits = (param: Pick<PipelineParam, 'type' | 'kind' | 'default'>, name: string): boolean => {
  const exts = paramExts(param)
  return !exts || exts.some((x) => name.toLowerCase().endsWith(x))
}

/** Подходит ли файл параметру по семейству: у параметра семьи нет, у файла она неизвестна или совпала. */
export const familyFits = (param: Pick<PipelineParam, 'family'>, family: string | null | undefined): boolean => !param.family || !family || family === param.family

/** Подходит ли файл параметру: и по семейству, и по формату (загрузчик другого формата файл не откроет). */
export const modelFits = (param: Pick<PipelineParam, 'family' | 'type' | 'kind' | 'default'>, f: Pick<ModelFile, 'family' | 'name'>): boolean => familyFits(param, f.family) && extFits(param, f.name)

/**
 * Годится ли значение `model`/`lora` параметру, когда файл известен только по имени (перенос между пайплайнами,
 * запомненные значения). `familyOf` — семейство из списка с диска; нет его — догадка по папке и имени.
 * Остальные типы параметров проверки не имеют.
 */
export function valueFits(param: PipelineParam, value: string | number | undefined, familyOf?: (value: string) => string | null | undefined): boolean {
  if (param.type !== 'model' && param.type !== 'lora') return true
  if (typeof value !== 'string' || !value) return false
  if (!extFits(param, value)) return false
  const fam = familyOf ? familyOf(value) : undefined
  return familyFits(param, fam === undefined ? familyOfName(value) : fam)
}

/** Виды файлов без семейств: интерфейс про семейство молчит. */
export const noFamily = (kind: ModelFile['kind'] | undefined): boolean => kind === 'upscale' || kind === 'seedvr2'

/** Строка в списке: файл, размер, семейство («семейство не указано» — когда неизвестно). */
export function modelLabel(f: ModelFile, familyLabel: (id: string) => string): string {
  if (noFamily(f.kind)) return `${f.name} · ${sizeText(f.bytes)}` // у апскейлеров и моделей SeedVR2 семейств нет
  return `${f.name} · ${sizeText(f.bytes)} · ${f.family ? familyLabel(f.family) : 'семейство не указано'}`
}

/**
 * Что можно выбрать, по порядку: файлы нужного семейства, затем «семейство не указано». Чужое семейство и чужой формат
 * скрыты; «показать все» добавляет их в конец, но выбрать их нельзя (`blocked` — с причиной). Выбранное значение остаётся
 * в списке всегда, даже если файла уже нет на диске, — иначе список «съел» бы значение по умолчанию молча.
 */
export function modelChoices(param: PipelineParam, files: ModelFile[], current: string, showAll: boolean): { options: string[]; blocked: Record<string, string> } {
  const mine: string[] = []
  const unknown: string[] = []
  const blocked: Record<string, string> = {}
  for (const f of files) {
    if (!extFits(param, f.name)) blocked[f.name] = `формат не тот: нужен ${paramExts(param)!.join(' / ')}`
    else if (!familyFits(param, f.family)) blocked[f.name] = `другое семейство (${f.family})`
    else if (param.family && !f.family) unknown.push(f.name)
    else mine.push(f.name)
  }
  const options = [...mine, ...unknown, ...(showAll ? Object.keys(blocked) : [])]
  if (current && !options.includes(current)) options.unshift(current)
  return { options, blocked: showAll ? blocked : {} }
}

/** Список имён без чужого — прежний вид для проверок и сравнения. */
export const modelOptions = (param: PipelineParam, files: ModelFile[], current: string): string[] => modelChoices(param, files, current, false).options

/** Строка в списке LoRA: название, файл, размер. */
export const loraLine = (f: Pick<LoraFile, 'name' | 'title' | 'bytes'>, label: string): string => `${label} · ${f.name} · ${sizeText(f.bytes)}`
