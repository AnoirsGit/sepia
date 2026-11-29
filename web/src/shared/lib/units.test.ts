import { describe, expect, it } from 'vitest'
import { resultWord } from './units'

describe('что получилось', () => {
  it('ролики по-русски', () => {
    expect([1, 2, 4, 5, 11, 21, 22].map((n) => resultWord('video', n))).toEqual(['1 ролик', '2 ролика', '4 ролика', '5 роликов', '11 роликов', '21 ролик', '22 ролика'])
  })
  it('картинки и файлы', () => {
    expect(resultWord('image', 3)).toBe('3 картинки')
    expect(resultWord('image', 0)).toBe('0 картинок')
    expect(resultWord('tool', 2)).toBe('2 файла')
    expect(resultWord(undefined, 1)).toBe('1 картинка')
  })
})
