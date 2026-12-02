import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { collapseGroups, entryTitle, sameGroup, variantsOf, withVariant } from './groups'

const p = (id: string, extra: Partial<Pipeline> = {}) => ({ id, title: id, params: [], ...extra }) as unknown as Pipeline
const simple = p('krea2-i2i', { title: 'Krea 2 — реализм и стили', group: { id: 'krea2', label: 'Krea 2', order: 0 }, variant: 'простой' })
const face = p('krea2-face', { title: 'Krea 2 — с лицами', group: { id: 'krea2', label: 'Krea 2', order: 1 }, variant: 'с лицами' })
const only = p('krea2-face-only', { title: 'Krea 2 — только лица', group: { id: 'krea2', order: 2 }, variant: 'только лица' })
const upscale = p('upscale')
// как в каталоге сервера: по имени папки, то есть «с лицами» раньше «простого»
const catalog = [upscale, face, only, simple]

describe('группы воркфлоу', () => {
  it('варианты — по порядку группы, а не по каталогу', () => {
    expect(variantsOf(catalog, only).map((x) => x.id)).toEqual(['krea2-i2i', 'krea2-face', 'krea2-face-only'])
    expect(variantsOf(catalog, upscale)).toEqual([upscale])
  })
  it('в списке группа — один пункт, её первый вариант, на месте первого появления', () => {
    expect(collapseGroups(catalog).map((x) => x.id)).toEqual(['upscale', 'krea2-i2i'])
    expect(collapseGroups([simple, upscale]).map((x) => x.id)).toEqual(['krea2-i2i', 'upscale'])
  })
  it('подпись пункта: название группы, иначе общая часть заголовка; одиночка и группа из одного — свой заголовок', () => {
    expect(entryTitle(catalog, simple)).toBe('Krea 2')
    expect(entryTitle(catalog, p('x', { title: 'Мир — тихий', group: { id: 'g' }, variant: 'a' }))).toBe('Мир — тихий')
    expect(entryTitle([simple, face, p('g1', { title: 'Мир — тихий', group: { id: 'g' }, variant: 'a' }), p('g2', { title: 'Мир — громкий', group: { id: 'g' }, variant: 'b' })], p('g1', { title: 'Мир — тихий', group: { id: 'g' }, variant: 'a' }))).toBe('Мир')
    expect(entryTitle(catalog, upscale)).toBe('upscale')
  })
  it('один пункт на группу: любой её вариант считается выбранным', () => {
    expect(sameGroup(only, simple)).toBe(true)
    expect(sameGroup(only, upscale)).toBe(false)
    expect(sameGroup(undefined, simple)).toBe(false)
  })
  it('заголовок прогона показывает вариант, но не повторяет его', () => {
    expect(withVariant('Krea 2 — реализм и стили', simple)).toBe('Krea 2 — реализм и стили · простой')
    expect(withVariant('Krea 2 — с лицами', face)).toBe('Krea 2 — с лицами')
    expect(withVariant('Апскейл', upscale)).toBe('Апскейл')
    expect(withVariant('Апскейл', undefined)).toBe('Апскейл')
  })
})
