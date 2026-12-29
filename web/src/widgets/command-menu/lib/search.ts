import type { TaskId } from '@contract'

/** Группы — в этом порядке и в списке: сначала дело, страницы — последними, они и так в шапке. */
export const GROUPS = ['Что сделать', 'Модели', 'Последние работы', 'Страницы'] as const

export interface Command {
  id: string
  group: (typeof GROUPS)[number]
  label: string
  /** Тихо, сразу за подписью: чем это полезно. */
  hint?: string
  /** Тихо, справа: состояние и время прогона, для какого дела модель. */
  note?: string
  /** Чего на экране нет, но так могут искать: «увеличить», имя файла модели. */
  words?: string
  /** Только в ответ на запрос: в пустом поиске такое — шум. */
  onQuery?: boolean
  icon?: TaskId
  to: string
}

const norm = (s: string) => s.toLowerCase().replaceAll('ё', 'е')

/**
 * Поиск: каждое слово запроса должно найтись в подписи, пояснении или скрытых словах, порядок слов не важен. Подпись,
 * которая начинается с запроса, — выше; при равенстве порядок исходный (свежие работы сверху). Пустой запрос — то, с
 * чего обычно начинают.
 */
export function findCommands(list: Command[], query: string): Command[] {
  const words = norm(query).split(/\s+/).filter(Boolean)
  const hits = words.length
    ? list.filter((c) => { const t = norm(`${c.label} ${c.hint ?? ''} ${c.note ?? ''} ${c.words ?? ''}`); return words.every((w) => t.includes(w)) })
    : list.filter((c) => !c.onQuery)
  const starts = (c: Command) => Number(words.length > 0 && norm(c.label).startsWith(words[0]!))
  // Группы не перемешиваются: в списке у каждой один заголовок.
  return GROUPS.flatMap((g) => hits.filter((c) => c.group === g).sort((a, b) => starts(b) - starts(a)))
}

/** Строка ниже или выше, по кругу. Пустой список — остаёмся на нуле. */
export const stepIndex = (i: number, n: number, dir: 1 | -1): number => (n === 0 ? 0 : (i + dir + n) % n)

/** Ctrl+K / ⌘K. По клавише, а не по букве: в русской раскладке `key` на ней — «л». */
export const isOpenKey = (e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean =>
  e.code === 'KeyK' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
