// Форматирование для людей. Правило из docs/ui.md: время — «3 мин 20 с», а не «200 с».

/** Секунды → «48 с», «3 мин 20 с», «1 ч 5 мин». Секунды у часов отбрасываем: там они шум. */
export function formatDuration(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds)) return '—'
  const s = Math.max(0, Math.round(totalSeconds))
  if (s < 60) return `${s} с`
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (h > 0) return m > 0 ? `${h} ч ${m} мин` : `${h} ч`
  return sec > 0 ? `${m} мин ${sec} с` : `${m} мин`
}

/** Выбор формы слова: 1 файл, 2 файла, 5 файлов, 21 файл, 11 файлов. */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100
  const b = a % 10
  if (a > 10 && a < 20) return many
  if (b > 1 && b < 5) return few
  if (b === 1) return one
  return many
}

export const countWord = (n: number, one: string, few: string, many: string) => `${n} ${plural(n, one, few, many)}`

/** Мегабайты памяти карты → «14,1» ГБ: запятая, одна цифра. */
export function formatGb(mb: number): string {
  return (mb / 1024).toFixed(1).replace('.', ',')
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} Б`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} КБ`
  return `${(bytes / 1024 / 1024).toFixed(1).replace('.', ',')} МБ`
}

/** «14:02» или «14:02:41» из ISO-строки, по местному времени. */
export function formatClock(iso: string, withSeconds = false): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getHours())}:${p(d.getMinutes())}${withSeconds ? ':' + p(d.getSeconds()) : ''}`
}

/** Сколько прошло между двумя моментами, секундами (не меньше нуля). */
export function secondsBetween(fromIso: string, to: number | string): number {
  const end = typeof to === 'number' ? to : Date.parse(to)
  return Math.max(0, Math.round((end - Date.parse(fromIso)) / 1000))
}

export function isSameLocalDay(iso: string, now: number): boolean {
  const a = new Date(iso)
  const b = new Date(now)
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** «30.11 14:05» — когда сделан результат; год не нужен, пока смотрим на свежее. */
export function formatShortDate(iso: string): string {
  const d = new Date(iso)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getDate())}.${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}`
}
