import { describe, expect, it } from 'vitest'
import { FIT, percentOf, viewAt100, zoomAt } from '@/shared/lib/zoom'
import { frameOf, full, isClose, isFit, scale, seenOf, toggle } from './frame'

const box = { w: 1000, h: 800 }
const big = { w: 3000, h: 3000 }

describe('картинка в просмотре', () => {
  it('вписана — целиком и по центру', () => {
    expect(frameOf(FIT, box, big, 1)).toEqual({ left: 100, top: 0, width: 800, height: 800 })
  })
  it('размер ещё не известен — всё место, а не пустота', () => {
    expect(frameOf({ zoom: 3, x: 50, y: 0 }, box, null, 1)).toEqual({ left: 0, top: 0, width: 1000, height: 800 })
  })
  it('100% — ровно свой размер и ровно по точкам экрана: на полпикселя мимо картинка мылится', () => {
    const odd = { w: 3001, h: 3001 }
    const f = frameOf(viewAt100(FIT, box, odd), box, odd, 1)
    expect(f.width).toBeCloseTo(3001)
    expect(Number.isInteger(f.left)).toBe(true)
    // Плотный экран: две точки на пиксель, поэтому половинка — тоже ровно.
    expect(frameOf({ zoom: 1, x: 0, y: 0 }, { w: 1001, h: 800 }, { w: 800, h: 800 }, 2).left).toBe(100.5)
  })
  it('варианты одного файла разного размера стоят на том же месте и одинаково крупно', () => {
    const v = zoomAt(FIT, 3, { x: 120, y: -80 }, box, big)
    const [a, b] = [frameOf(v, box, big, 1), frameOf(v, box, { w: 750, h: 750 }, 1)]
    expect(b.width).toBeCloseTo(a.width)
    expect([b.left, b.top]).toEqual([a.left, a.top])
  })
  it('видимая часть: вписана — вся картинка, приближена — не шире экрана', () => {
    const f = frameOf(FIT, box, big, 1)
    expect(seenOf(f, box, 16)).toEqual(f)
    expect(seenOf(frameOf(viewAt100(FIT, box, big), box, big, 1), box, 16)).toEqual({ left: -16, top: 0, width: 1032, height: 800 })
  })
})

describe('двойной щелчок', () => {
  it('вписана → 100% у точки под мышью → снова вписана', () => {
    const at = { x: 200, y: 100 }
    const v = toggle(FIT, at, box, big)
    expect(percentOf(v, box, big)).toBe(100)
    const [a, b] = [frameOf(FIT, box, big, 1), frameOf(v, box, big, 1)]
    // Доля картинки под мышью та же, что до щелчка.
    const part = (f: { left: number; width: number }) => (box.w / 2 + at.x - f.left) / f.width
    expect(part(b)).toBeCloseTo(part(a), 2)
    expect(toggle(v, at, box, big)).toEqual(FIT)
  })
  it('картинка меньше экрана: до 100% приближать нечего — приближаем вдвое', () => {
    const small = { w: 400, h: 400 }
    expect(toggle(FIT, { x: 0, y: 0 }, box, small).zoom).toBe(2)
  })
  it('приближено — это заметно, а не на сотую долю', () => {
    expect(isClose(FIT)).toBe(false)
    expect(isClose({ zoom: 1.005, x: 0, y: 0 })).toBe(false)
    expect(isClose({ zoom: 1.25, x: 0, y: 0 })).toBe(true)
  })
})

describe('ровно 100%', () => {
  const small = { w: 400, h: 400 }
  it('большая картинка — приближается, маленькая — уменьшается до своего размера и стоит по центру', () => {
    expect(percentOf(full(FIT, box, big), box, big)).toBe(100)
    expect(frameOf(full(FIT, box, small), box, small, 1)).toEqual({ left: 300, top: 200, width: 400, height: 400 })
    expect([isFit(full(FIT, box, small)), isClose(full(FIT, box, small))]).toEqual([false, false])
  })
  it('с маленькой на её 100%: «ближе» приближает шаг за шагом, «дальше» оставляет как есть, а не увеличивает', () => {
    const v = full(FIT, box, small)
    expect(scale(v, 1.25, { x: 0, y: 0 }, box, small)).toEqual({ zoom: 0.625, x: 0, y: 0 })
    expect(scale(v, 2.5, { x: 0, y: 0 }, box, small).zoom).toBe(1.25)
    expect(scale(v, 0.8, { x: 0, y: 0 }, box, small)).toBe(v)
  })
  it('перешли с большого варианта на маленький за его пределом: «ближе» не отодвигает', () => {
    const v = { zoom: 14, x: 0, y: 0 }
    expect(scale(v, 1.25, { x: 0, y: 0 }, box, small)).toBe(v)
  })
})
