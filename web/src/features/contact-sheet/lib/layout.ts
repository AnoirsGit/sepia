// Раскладка «листа» — картинки сеткой с подписями, для показа. Чистая математика без canvas: её можно проверить тестом.

export interface Box { w: number; h: number }

/** Сколько колонок: до трёх картинок — все в ряд, дальше 2, 3 или 4, чтобы лист не вытягивался в ленту. */
export function sheetCols(count: number): number {
  if (count <= 3) return Math.max(1, count)
  if (count === 4) return 2
  if (count <= 9) return 3
  return 4
}

export interface SheetSpec { count: number; cols: number; cell: number; gap: number; pad: number; titleH: number; captionH: number }

export function sheetLayout(s: SheetSpec): { width: number; height: number; cells: Array<{ x: number; y: number }> } {
  const rows = Math.ceil(s.count / s.cols)
  const cells = Array.from({ length: s.count }, (_, i) => ({
    x: s.pad + (i % s.cols) * (s.cell + s.gap),
    y: s.pad + s.titleH + Math.floor(i / s.cols) * (s.cell + s.captionH + s.gap),
  }))
  return {
    width: s.pad * 2 + s.cols * s.cell + (s.cols - 1) * s.gap,
    height: s.pad * 2 + s.titleH + rows * (s.cell + s.captionH) + (rows - 1) * s.gap,
    cells,
  }
}

/** Вписать картинку в квадрат ячейки по центру, не искажая. */
export function containIn(img: Box, cell: number): { x: number; y: number; w: number; h: number } {
  if (img.w <= 0 || img.h <= 0) return { x: 0, y: 0, w: cell, h: cell }
  const k = Math.min(cell / img.w, cell / img.h)
  const w = Math.round(img.w * k)
  const h = Math.round(img.h * k)
  return { x: Math.round((cell - w) / 2), y: Math.round((cell - h) / 2), w, h }
}
