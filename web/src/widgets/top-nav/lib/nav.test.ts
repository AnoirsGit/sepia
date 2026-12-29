import { describe, expect, it } from 'vitest'
import { inMore, PAGES } from './nav'

describe('верхнее меню', () => {
  it('«Ещё» подсвечен на своих страницах и на вложенных, но не на соседних', () => {
    expect(inMore('/compare')).toBe(true)
    expect(inMore('/compare/file/a.png')).toBe(true)
    expect(inMore('/')).toBe(false)
    expect(inMore('/works')).toBe(false)
    expect(inMore('/newer')).toBe(false)
  })
  it('в поиске есть все страницы, без повторов', () => {
    expect(new Set(PAGES.map((p) => p.to)).size).toBe(PAGES.length)
    expect(PAGES.map((p) => p.to)).toContain('/journal')
  })
})
