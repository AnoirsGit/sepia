// Ручной выбор семейства: свой JSON sepia (не рядом с файлами в ComfyUI). Две «полки»: lora (по имени) и model (вид:имя).
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomUUID } from 'node:crypto'

export type Shelf = 'lora' | 'model'
type Data = Record<Shelf, Record<string, string>>

export interface FamilyStore {
  get(shelf: Shelf, key: string): string | undefined
  /** null — снять ручной выбор. Запись атомарная: временный файл и rename. */
  set(shelf: Shelf, key: string, family: string | null): void
}

/** Подписи семейств для интерфейса; неизвестное показывается своим id. */
export const FAMILY_LABELS: Record<string, string> = { qwen: 'Qwen', krea2: 'Krea 2' }
export const familyLabel = (id: string) => FAMILY_LABELS[id] ?? id

export function openFamilyStore(file: string): FamilyStore {
  let data: Data = { lora: {}, model: {} }
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8'))
    for (const shelf of ['lora', 'model'] as const) {
      const o = raw?.[shelf]
      if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) if (typeof v === 'string') data[shelf][k] = v
    }
  } catch { /* файла нет или он битый — выбора нет; битый перезапишется при первой правке */ }
  return {
    get: (shelf, key) => data[shelf][key],
    set(shelf, key, family) {
      const next: Data = { lora: { ...data.lora }, model: { ...data.model } }
      if (family === null) delete next[shelf][key]
      else next[shelf][key] = family
      mkdirSync(dirname(file), { recursive: true })
      const tmp = `${file}.${randomUUID()}.tmp`
      writeFileSync(tmp, JSON.stringify(next, null, 2) + '\n')
      renameSync(tmp, file)
      data = next
    },
  }
}

/**
 * Семейство по имени файла — последняя догадка, когда нет ни ручного выбора, ни заголовка, ни папки.
 * Файлы в корне models/diffusion_models (`qwen-image-edit-2511-Q5.gguf`, `krea2_turbo_int8_convrot.safetensors`)
 * иначе числились «не указано» и подходили любому пайплайну — в форму Qwen попадала модель Krea 2 (docs/notes.md).
 * Смотрим только последнюю часть пути, без регистра. null — имя ничего не говорит.
 */
export function familyFromName(name: string): string | null {
  const base = (name.split('/').pop() ?? name).toLowerCase()
  if (base.includes('qwen')) return 'qwen'
  if (base.includes('krea')) return 'krea2'
  if (/(^|[^a-z])wan([^a-z]|$)/.test(base)) return 'wan' // wan2, wan22, _wan, wan_ — но не «swan» и не «wander»
  if (base.includes('flux')) return 'flux'
  if (base.includes('ltx')) return 'ltx'
  return null
}
