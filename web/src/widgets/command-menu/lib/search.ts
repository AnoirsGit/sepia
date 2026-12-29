export interface Command {
  id: string
  group: 'Страницы' | 'Запустить' | 'Прогоны'
  label: string
  /** Тихая подпись справа: состояние и время прогона, вид файла. */
  note?: string
  to: string
}

const norm = (s: string) => s.toLowerCase().replaceAll('ё', 'е')

/**
 * Поиск по командам: каждое слово запроса должно найтись в подписи или пояснении, порядок слов не важен.
 * Подпись, которая начинается с запроса, — выше; при равенстве порядок исходный (свежие прогоны сверху).
 */
export function findCommands(list: Command[], query: string): Command[] {
  const words = norm(query).split(/\s+/).filter(Boolean)
  if (!words.length) return list
  const hits = list.filter((c) => { const t = norm(`${c.label} ${c.note ?? ''} ${c.group}`); return words.every((w) => t.includes(w)) })
  const starts = (c: Command) => Number(norm(c.label).startsWith(words[0]!))
  // Группы не перемешиваются: в списке у каждой один заголовок.
  const order = [...new Set(hits.map((c) => c.group))]
  return order.flatMap((g) => hits.filter((c) => c.group === g).sort((a, b) => starts(b) - starts(a)))
}

/** Строка ниже или выше, по кругу. Пустой список — остаёмся на нуле. */
export const stepIndex = (i: number, n: number, dir: 1 | -1): number => (n === 0 ? 0 : (i + dir + n) % n)

/** Ctrl+K / ⌘K. По клавише, а не по букве: в русской раскладке `key` на ней — «л». */
export const isOpenKey = (e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>): boolean =>
  e.code === 'KeyK' && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey
