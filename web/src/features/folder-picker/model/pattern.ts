// Шаблон имени файла как набор «чипов»: подстановки {name}, {variant} и обычные куски текста между ними.
// Чистые функции: окно «Куда сохранить» только рисует их результат.
import { PLACEHOLDERS, type Placeholder } from '@/shared/lib/naming'

export interface Part {
  kind: 'ph' | 'text'
  value: string // для ph — имя подстановки без скобок
}

/** `{name}__{variant}` → [ph name, text «__», ph variant]. */
export function splitPattern(pattern: string): Part[] {
  const out: Part[] = []
  let last = 0
  for (const m of pattern.matchAll(/\{([^{}]*)\}/g)) {
    if (m.index > last) out.push({ kind: 'text', value: pattern.slice(last, m.index) })
    out.push({ kind: 'ph', value: m[1]! })
    last = m.index + m[0].length
  }
  if (last < pattern.length) out.push({ kind: 'text', value: pattern.slice(last) })
  return out
}

export const joinParts = (parts: Part[]): string => parts.map((p) => (p.kind === 'ph' ? `{${p.value}}` : p.value)).join('')

const isSeparator = (p: Part | undefined) => !!p && p.kind === 'text' && /^[\s_.\-]+$/.test(p.value)

/** Добавить подстановку в конец; между подстановками ставится тот же разделитель, что уже в шаблоне (по умолчанию «_»). */
export function addPlaceholder(pattern: string, ph: Placeholder): string {
  if (pattern === '') return `{${ph}}`
  const parts = splitPattern(pattern)
  const sep = parts.find(isSeparator)?.value ?? '_'
  return isSeparator(parts[parts.length - 1]) ? `${pattern}{${ph}}` : `${pattern}${sep}{${ph}}`
}

/** Убрать часть по номеру вместе с соседним разделителем, чтобы не остались «__» на краю. */
export function removePart(pattern: string, index: number): string {
  const parts = splitPattern(pattern)
  if (index < 0 || index >= parts.length) return pattern
  const drop = new Set([index])
  if (isSeparator(parts[index - 1])) drop.add(index - 1)
  else if (isSeparator(parts[index + 1])) drop.add(index + 1)
  return joinParts(parts.filter((_, i) => !drop.has(i)))
}

/** Какие подстановки ещё не использованы — их предлагаем кнопками «+». */
export const unusedPlaceholders = (pattern: string): Placeholder[] => {
  const used = new Set(splitPattern(pattern).filter((p) => p.kind === 'ph').map((p) => p.value))
  return PLACEHOLDERS.filter((p) => !used.has(p))
}

/** Короткое пояснение к чипу: что подставится. */
export const PLACEHOLDER_HINT: Record<Placeholder, string> = {
  name: 'имя исходного файла', variant: 'вариант сравнения (модель, стиль)', pipeline: 'пайплайн', seq: 'номер шага',
  date: 'дата 2026-12-02', time: 'время 14-05', run: 'короткий номер прогона',
}
