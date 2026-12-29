import { describe, expect, it } from 'vitest'
import { findCommands, isOpenKey, stepIndex, type Command } from './search'

const list: Command[] = [
  { id: 'p1', group: 'Страницы', label: 'Лента', to: '/' },
  { id: 'p2', group: 'Страницы', label: 'Журнал', to: '/journal' },
  { id: 'n1', group: 'Запустить', label: 'Апскейл видео', to: '/new?pipeline=upscale-video' },
  { id: 'n2', group: 'Запустить', label: 'Товар в сцене', to: '/new?pipeline=product-scene' },
  { id: 'r1', group: 'Прогоны', label: 'Товар в сцене · ёлка.png', note: 'готово, 21:32', to: '/runs/1' },
  { id: 'r2', group: 'Прогоны', label: 'Апскейл · cafe.png', note: 'упало, 20:10', to: '/runs/2' },
]
const ids = (q: string) => findCommands(list, q).map((c) => c.id)

describe('findCommands', () => {
  it('пустой запрос — всё, в исходном порядке', () => expect(ids('  ')).toEqual(['p1', 'p2', 'n1', 'n2', 'r1', 'r2']))
  it('слова в любом порядке и регистре', () => expect(ids('CAFE апск')).toEqual(['r2']))
  it('ищет и в пояснении: «упало» находит упавший прогон', () => expect(ids('упало')).toEqual(['r2']))
  it('«елка» находит «ёлка»', () => expect(ids('елка')).toEqual(['r1']))
  it('группы идут подряд, не вперемешку', () => expect(ids('сцене')).toEqual(['n2', 'r1']))
  it('совпадение с начала подписи — выше внутри группы', () => {
    const l: Command[] = [{ id: 'a', group: 'Прогоны', label: 'Стиль · видео', to: '/a' }, { id: 'b', group: 'Прогоны', label: 'Видео · x2', to: '/b' }]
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
