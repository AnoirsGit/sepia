import { describe, expect, it } from 'vitest'
import { addPlaceholder, joinParts, removePart, splitPattern, unusedPlaceholders } from './pattern'

describe('шаблон имени из чипов', () => {
  it('режется на подстановки и текст, и склеивается обратно без потерь', () => {
    const p = '{name}__{variant}-v2'
    expect(splitPattern(p)).toEqual([
      { kind: 'ph', value: 'name' }, { kind: 'text', value: '__' }, { kind: 'ph', value: 'variant' }, { kind: 'text', value: '-v2' },
    ])
    expect(joinParts(splitPattern(p))).toBe(p)
    expect(splitPattern('')).toEqual([])
  })
  it('добавление: в пустой шаблон без разделителя, дальше — тем же разделителем, что уже есть', () => {
    expect(addPlaceholder('', 'name')).toBe('{name}')
    expect(addPlaceholder('{name}', 'date')).toBe('{name}_{date}')
    expect(addPlaceholder('{name}__{variant}', 'seq')).toBe('{name}__{variant}__{seq}')
    expect(addPlaceholder('{name}_', 'seq')).toBe('{name}_{seq}')
  })
  it('удаление: уходит и разделитель рядом, на краях не остаётся «__»', () => {
    expect(removePart('{name}__{variant}', 2)).toBe('{name}')
    expect(removePart('{name}__{variant}', 0)).toBe('{variant}')
    expect(removePart('{a}_{name}_{b}'.replace('{a}', '{date}').replace('{b}', '{seq}'), 2)).toBe('{date}_{seq}')
    expect(removePart('{name}', 5)).toBe('{name}')
    expect(removePart('{name}', 0)).toBe('')
  })
  it('неиспользованные подстановки — кнопки «+»', () => {
    expect(unusedPlaceholders('{name}__{variant}')).toEqual(['pipeline', 'seq', 'date', 'time', 'run'])
  })
})
