import { describe, expect, it } from 'vitest'
import { saveToRequest } from './request'

describe('save формы → запрос', () => {
  it('стандартное в запрос не идёт: корень outputs, «добавить -2», пустое', () => {
    expect(saveToRequest({ dir: '', pattern: '' })).toBeNull()
    expect(saveToRequest({ dir: ' ', pattern: ' ', root: 'outputs', onTaken: 'suffix' })).toBeNull()
  })
  it('старый вид: одна папка — как раньше, без новых полей', () => {
    expect(saveToRequest({ dir: 'клиент/баннеры', pattern: '' })).toEqual({ dir: 'клиент/баннеры' })
  })
  it('другой корень и «пропустить» уходят в запрос', () => {
    expect(saveToRequest({ dir: 'a', pattern: '{name}', root: 'work', onTaken: 'skip' })).toEqual({ root: 'work', dir: 'a', pattern: '{name}', onTaken: 'skip' })
    expect(saveToRequest({ dir: '', pattern: '', onTaken: 'skip' })).toEqual({ onTaken: 'skip' })
  })
})
