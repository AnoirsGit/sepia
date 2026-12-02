import { describe, expect, it } from 'vitest'
import { containIn, sheetCols, sheetLayout } from './layout'

describe('лист для показа', () => {
  it('колонки по числу картинок', () => {
    expect([1, 2, 3, 4, 5, 9, 10].map(sheetCols)).toEqual([1, 2, 3, 2, 3, 3, 4])
  })
  it('размер и позиции ячеек: девять картинок — три на три', () => {
    const l = sheetLayout({ count: 9, cols: 3, cell: 300, gap: 20, pad: 40, titleH: 80, captionH: 50 })
    expect(l.width).toBe(40 * 2 + 3 * 300 + 2 * 20)
    expect(l.height).toBe(40 * 2 + 80 + 3 * 350 + 2 * 20)
    expect(l.cells[0]).toEqual({ x: 40, y: 120 })
    expect(l.cells[4]).toEqual({ x: 40 + 320, y: 120 + 370 })
    expect(l.cells).toHaveLength(9)
  })
  it('картинка вписывается без искажений и по центру', () => {
    expect(containIn({ w: 400, h: 200 }, 100)).toEqual({ x: 0, y: 25, w: 100, h: 50 })
    expect(containIn({ w: 0, h: 0 }, 100)).toEqual({ x: 0, y: 0, w: 100, h: 100 })
  })
})
