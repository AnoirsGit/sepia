import { describe, expect, it } from 'vitest'
import { countWord, formatBytes, formatDuration, formatGb, plural } from './format'

describe('formatDuration', () => {
  it('секунды — «48 с»', () => expect(formatDuration(48)).toBe('48 с'))
  it('минуты и секунды', () => expect(formatDuration(200)).toBe('3 мин 20 с'))
  it('ровные минуты без «0 с»', () => expect(formatDuration(120)).toBe('2 мин'))
  it('часы без секунд', () => expect(formatDuration(3900)).toBe('1 ч 5 мин'))
  it('ровный час', () => expect(formatDuration(3600)).toBe('1 ч'))
  it('ноль и отрицательное — «0 с»', () => {
    expect(formatDuration(0)).toBe('0 с')
    expect(formatDuration(-5)).toBe('0 с')
  })
  it('округляет дробные', () => expect(formatDuration(59.6)).toBe('1 мин'))
  it('не число — тире', () => expect(formatDuration(NaN)).toBe('—'))
})

describe('plural и числа', () => {
  it('падежи', () => {
    expect(plural(1, 'картинка', 'картинки', 'картинок')).toBe('картинка')
    expect(plural(2, 'картинка', 'картинки', 'картинок')).toBe('картинки')
    expect(plural(5, 'картинка', 'картинки', 'картинок')).toBe('картинок')
    expect(plural(11, 'картинка', 'картинки', 'картинок')).toBe('картинок')
    expect(plural(21, 'картинка', 'картинки', 'картинок')).toBe('картинка')
    expect(countWord(20, 'шаг', 'шага', 'шагов')).toBe('20 шагов')
  })
  it('память с запятой', () => expect(formatGb(14438)).toBe('14,1'))
  it('байты', () => {
    expect(formatBytes(500)).toBe('500 Б')
    expect(formatBytes(2048)).toBe('2 КБ')
    expect(formatBytes(3 * 1024 * 1024)).toBe('3,0 МБ')
  })
})
