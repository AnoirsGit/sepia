import { describe, expect, it } from 'vitest'
import { clampPan, clampZoom, FIT, fitScale, panBy, percentOf, viewAt100, zoomAt, zoomFor100 } from './zoom'

const box = { w: 800, h: 600 }
const img = { w: 3072, h: 3072 }

describe('масштаб и сдвиг', () => {
  it('по размеру — целиком в области', () => {
    expect(fitScale(box, img)).toBeCloseTo(600 / 3072)
  })
  it('100% — пиксель в пиксель', () => {
    const v = viewAt100(FIT, box, img)
    expect(percentOf(v, box, img)).toBe(100)
    expect(zoomFor100(box, img)).toBeCloseTo(3072 / 600)
  })
  it('сдвиг не выпускает картинку за край и в «по размеру» стоит по центру', () => {
    expect(clampPan({ zoom: 1, x: 500, y: -500 }, box, img)).toMatchObject({ zoom: 1, x: 0 }) // y: по высоте влезает впритык, по ширине — с полями
    const z = viewAt100(FIT, box, img)
    const far = panBy(z, 99999, -99999, box, img)
    expect(far.x).toBeCloseTo((3072 - 800) / 2)
    expect(far.y).toBeCloseTo(-(3072 - 600) / 2)
  })
  it('зум колесом держит точку под курсором на месте', () => {
    const start = viewAt100(FIT, box, img)
    const a = { x: 100, y: 50 }
    const v = zoomAt(start, 1.5, a, box, img)
    const s0 = fitScale(box, img) * start.zoom
    const s1 = fitScale(box, img) * v.zoom
    // точка контента под курсором до и после — та же
    expect((a.x - v.x) / s1).toBeCloseTo((a.x - start.x) / s0)
    expect((a.y - v.y) / s1).toBeCloseTo((a.y - start.y) / s0)
  })
  it('зум зажат между «по размеру» и верхней границей', () => {
    expect(clampZoom(0.1, box, img)).toBe(1)
    expect(clampZoom(1e6, box, img)).toBeLessThan(1e6)
  })
})
