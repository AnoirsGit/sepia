/**
 * Семейство по имени файла — зеркало server/src/families.ts `familyFromName`: последняя догадка, когда файл лежит
 * в корне папки и ни ручного выбора, ни заголовка нет. Правила должны совпадать с серверными: по ним интерфейс
 * убирает из формы чужое, а сервер — отклоняет.
 */
export function familyFromName(name: string): string | null {
  const base = (name.split('/').pop() ?? name).toLowerCase()
  if (base.includes('qwen')) return 'qwen'
  if (base.includes('krea')) return 'krea2'
  if (/(^|[^a-z])wan([^a-z]|$)/.test(base)) return 'wan'
  if (base.includes('flux')) return 'flux'
  if (base.includes('ltx')) return 'ltx'
  return null
}

/** Семейство значения параметра по одному имени: первая папка пути, в корне — по имени файла. null — неизвестно. */
export const familyOfName = (name: string): string | null => (name.includes('/') ? name.split('/')[0]! : familyFromName(name))
