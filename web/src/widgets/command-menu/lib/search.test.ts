import { describe, expect, it } from 'vitest'
import { findCommands, isOpenKey, stepIndex, type Command } from './search'

const list: Command[] = [
  { id: 'p1', group: 'Страницы', label: 'Работы', to: '/works' },
  { id: 't1', group: 'Что сделать', label: 'Апскейл видео', hint: 'Каждый кадр крупнее', words: 'Увеличить', to: '/?task=upscale-video' },
  { id: 't2', group: 'Что сделать', label: 'Товар в сцене', to: '/?task=product-scene' },
  { id: 'm1', group: 'Модели', label: 'SeedVR2 3B', note: 'Апскейл видео', onQuery: true, to: '/?task=upscale-video&model=seedvr2-3b' },
  { id: 'r1', group: 'Последние работы', label: 'Товар в сцене · ёлка.png', note: 'готово, 21:32', to: '/runs/1' },
  { id: 'r2', group: 'Последние работы', label: 'Апскейл · cafe.png', note: 'упало, 20:10', to: '/runs/2' },
]
const ids = (q: string) => findCommands(list, q).map((c) => c.id)

describe('findCommands', () => {
  it('пустой запрос — то, с чего начинают: дело, работы, страницы; без того, что показываем по запросу', () => expect(ids('  ')).toEqual(['t1', 't2', 'r1', 'r2', 'p1']))
  it('слова в любом порядке и регистре', () => expect(ids('CAFE апск')).toEqual(['r2']))
  it('ищет и в пояснениях, и в скрытых словах', () => {
    expect(ids('упало')).toEqual(['r2'])
    expect(ids('увелич')).toEqual(['t1'])
    expect(ids('крупнее')).toEqual(['t1'])
  })
  it('«елка» находит «ёлка»', () => expect(ids('елка')).toEqual(['r1']))
  it('группы идут подряд и в своём порядке', () => expect(ids('апскейл')).toEqual(['t1', 'm1', 'r2']))
  it('название группы — не слово поиска: «работы» — это страница, а не все прогоны', () => expect(ids('работы')).toEqual(['p1']))
  it('совпадение с начала подписи — выше внутри группы', () => {
    const l: Command[] = [{ id: 'a', group: 'Последние работы', label: 'Стиль · видео', to: '/a' }, { id: 'b', group: 'Последние работы', label: 'Видео · x2', to: '/b' }]
    expect(findCommands(l, 'видео').map((c) => c.id)).toEqual(['b', 'a'])
  })
  it('ничего не нашлось — пусто', () => expect(ids('биткоин')).toEqual([]))
})

describe('клавиши', () => {
  it('стрелки ходят по кругу, пустой список не ломает счёт', () => {
    expect(stepIndex(0, 3, -1)).toBe(2)
    expect(stepIndex(2, 3, 1)).toBe(0)
    expect(stepIndex(0, 0, 1)).toBe(0)
  })
  it('Ctrl+K открывает и в русской раскладке', () => {
    const base = { altKey: false, shiftKey: false, ctrlKey: true, metaKey: false }
    expect(isOpenKey({ ...base, code: 'KeyK' })).toBe(true)
    expect(isOpenKey({ ...base, code: 'KeyK', ctrlKey: false, metaKey: true })).toBe(true)
    expect(isOpenKey({ ...base, code: 'KeyK', ctrlKey: false })).toBe(false)
    expect(isOpenKey({ ...base, code: 'KeyK', shiftKey: true })).toBe(false) // Ctrl+Shift+K — консоль браузера
  })
})
