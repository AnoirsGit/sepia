import { describe, expect, it } from 'vitest'
import { downloadName, fraction, keyOf, move, swipeKey } from './nav'

const f = (...ids: string[]) => ({ candidates: ids.map((id) => ({ id })) })
const files = [f('orig', 'anime', 'oil'), f('orig', 'oil'), f('orig')]

describe('навигация просмотра', () => {
  it('← → — варианты того же файла, на краю стоим', () => {
    expect(move({ file: 0, cand: 0 }, files, 'right')).toEqual({ file: 0, cand: 1 })
    expect(move({ file: 0, cand: 2 }, files, 'right')).toEqual({ file: 0, cand: 2 })
    expect(move({ file: 0, cand: 0 }, files, 'left')).toEqual({ file: 0, cand: 0 })
  })
  it('↑ ↓ — файлы; остаёмся на том же варианте, если он есть', () => {
    expect(move({ file: 0, cand: 2 }, files, 'down')).toEqual({ file: 1, cand: 1 }) // oil → oil
    expect(move({ file: 0, cand: 1 }, files, 'down')).toEqual({ file: 1, cand: 1 }) // anime нет — ближайший допустимый
    expect(move({ file: 1, cand: 1 }, files, 'down')).toEqual({ file: 2, cand: 0 })
    expect(move({ file: 2, cand: 0 }, files, 'down')).toEqual({ file: 2, cand: 0 })
    expect(move({ file: 1, cand: 0 }, files, 'up')).toEqual({ file: 0, cand: 0 })
  })
  it('пустой список и выход за границы не ломают', () => {
    expect(move({ file: 0, cand: 0 }, [], 'down')).toEqual({ file: 0, cand: 0 })
    expect(move({ file: 9, cand: 9 }, files, 'right')).toEqual({ file: 0, cand: 0 })
  })
  it('клавиши', () => {
    expect(keyOf('ArrowLeft')).toBe('left')
    expect(keyOf('ArrowDown')).toBe('down')
    expect(keyOf('a')).toBeNull()
  })
  it('смахивание: влево — следующий вариант, вверх — следующий файл, короткое и косое — ничего', () => {
    expect(swipeKey(-120, 10)).toBe('right')
    expect(swipeKey(120, 0)).toBe('left')
    expect(swipeKey(5, -130)).toBe('down')
    expect(swipeKey(40, 0)).toBeNull()
    expect(swipeKey(-100, 90)).toBeNull()
  })
  it('шторка и имя для скачивания', () => {
    expect(fraction(150, 100, 200)).toBe(0.25)
    expect(fraction(900, 100, 200)).toBe(1)
    expect(downloadName('e2e/проба/cafe__anime.png', 'cafe.png', '/x')).toBe('cafe__anime.png')
    expect(downloadName(null, 'cafe.png', '/up/u.png')).toBe('cafe.png')
    expect(downloadName(null, 'cafe', '/up/u.png?x=1')).toBe('cafe.png')
  })
})
