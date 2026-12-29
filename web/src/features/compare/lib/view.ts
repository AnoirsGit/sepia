// Раскладка окна сравнения: чистые функции без DOM. Масштаб и сдвиг — в `shared/lib/zoom.ts`.
import { valid, type Size } from '@/shared/lib/zoom'

/**
 * Единый «опорный» размер двух сторон: берём больший по площади. Обе стороны рисуются в нём, поэтому на экране
 * совпадают, даже если результат вчетверо больше оригинала; «100%» считается по результату.
 */
export function referenceSize(a: Size | null, b: Size | null): Size {
  const ok = [a, b].filter((s): s is Size => !!s && valid(s))
  if (!ok.length) return { w: 1, h: 1 }
  return ok.reduce((m, s) => (s.w * s.h > m.w * m.h ? s : m))
}

/** Положение шторки: доля ширины области (0…1) по координате указателя. */
export function wipeFraction(clientX: number, left: number, width: number): number {
  if (width <= 0) return 0.5
  return Math.max(0, Math.min(1, (clientX - left) / width))
}

/** Сколько колонок в сетке, чтобы плитки были не уже ~220 px и не больше трёх в ряд. */
export function gridColumns(count: number, width: number): number {
  const byWidth = Math.max(1, Math.floor(width / 220))
  return Math.max(1, Math.min(3, byWidth, Math.ceil(Math.sqrt(count))))
}
