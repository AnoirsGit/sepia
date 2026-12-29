export interface Crumb { label: string; to?: string }

const SECTION: Record<string, string> = { map: 'Карта', compare: 'Сравнение', journal: 'Журнал', actions: 'Все действия' }

/** Путь → «где я». Название прогона отдаёт `titleOf`; старого прогона в ленте нет — тогда просто «Прогон». */
export function crumbsOf(pathname: string, titleOf: (runId: string) => string | null): Crumb[] {
  const [a, b, c] = pathname.split('/').filter(Boolean)
  if (!a) return [{ label: 'Лента' }]
  if (a === 'runs' && b) {
    const run = titleOf(b) ?? 'Прогон'
    return c === 'compare' ? [{ label: 'Лента', to: '/' }, { label: run, to: `/runs/${b}` }, { label: 'Сравнение' }] : [{ label: 'Лента', to: '/' }, { label: run }]
  }
  if (a === 'compare' && b === 'file') return [{ label: 'Сравнение', to: '/compare' }, { label: 'Все результаты файла' }]
  if (a === 'new') return [{ label: 'Все действия', to: '/actions' }, { label: 'Новый прогон' }]
  if (a === 'pipelines') return [{ label: 'Все действия', to: '/actions' }, { label: 'Пайплайны' }]
  return [{ label: SECTION[a] ?? 'Нет такой страницы' }]
}
