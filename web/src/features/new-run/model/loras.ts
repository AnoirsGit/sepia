import type { LoraFile, LoraUse } from '@contract'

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
