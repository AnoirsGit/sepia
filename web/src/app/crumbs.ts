export interface Crumb { label: string; to?: string }

const SECTION: Record<string, string> = { works: 'Работы', map: 'Видеокарта', compare: 'Сравнить два файла', journal: 'Журнал', pipelines: 'Пайплайны', new: 'Подробная форма' }

/** Путь → «где я». Название прогона отдаёт `titleOf`; старого прогона в ленте нет — тогда просто «Прогон». */
export function crumbsOf(pathname: string, titleOf: (runId: string) => string | null): Crumb[] {
  const [a, b, c] = pathname.split('/').filter(Boolean)
  if (!a) return [{ label: 'Создать' }]
  if (a === 'runs' && b) {
    const run = titleOf(b) ?? 'Прогон'
    const works = { label: 'Работы', to: '/works' }
    return c === 'compare' ? [works, { label: run, to: `/runs/${b}` }, { label: 'Сравнение' }] : [works, { label: run }]
  }
  if (a === 'compare' && b === 'file') return [{ label: SECTION.compare!, to: '/compare' }, { label: 'Все результаты файла' }]
  return [{ label: SECTION[a] ?? 'Нет такой страницы' }]
}
