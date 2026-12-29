/** Разделы без выпадающей панели. «Создать» — главный экран: задание слева, результаты справа. */
export const LINKS = {
  create: { to: '/', label: 'Создать' },
  works: { to: '/works', label: 'Работы' },
  card: { to: '/map', label: 'Видеокарта' },
} as const

/** «Ещё»: нужно не каждый день. */
export const MORE: Array<{ to: string; label: string; note: string }> = [
  { to: '/compare', label: 'Сравнить два файла', note: 'Любые две картинки или ролика с диска' },
  { to: '/journal', label: 'Журнал', note: 'Сколько ушло карты и что падало' },
  { to: '/pipelines', label: 'Пайплайны', note: 'Что умеет каждый и всё ли на месте' },
  { to: '/new', label: 'Подробная форма', note: 'Все поля пайплайна на одной странице' },
]

/** Страницы для поиска (Ctrl+K). */
export const PAGES = [...Object.values(LINKS), ...MORE].map(({ to, label }) => ({ to, label }))

/** Подсвечены ли «Работы»: прогон и «все результаты файла» открывают оттуда, туда же ведут и крошки. */
export const inWorks = (pathname: string): boolean => /^\/(works$|runs\/|compare\/file\/)/.test(pathname)

/** Подсвечен ли «Ещё»: открыта одна из его страниц. */
export const inMore = (pathname: string): boolean => !inWorks(pathname) && MORE.some((m) => pathname === m.to || pathname.startsWith(`${m.to}/`))
