import { describe, expect, it } from 'vitest'
import { inMore, inWorks, PAGES } from './nav'

describe('верхнее меню', () => {
  it('«Ещё» подсвечен на своих страницах и на вложенных, но не на соседних', () => {
    expect(inMore('/compare')).toBe(true)
    expect(inMore('/pipelines/x')).toBe(true)
    expect(inMore('/')).toBe(false)
    expect(inMore('/works')).toBe(false)
    expect(inMore('/newer')).toBe(false)
  })
  it('прогон и все результаты файла — это «Работы», а не «Ещё»', () => {
    for (const p of ['/works', '/runs/r1', '/runs/r1/compare', '/compare/file/a.png']) expect([inWorks(p), inMore(p)]).toEqual([true, false])
    for (const p of ['/', '/compare', '/map', '/workshop']) expect(inWorks(p)).toBe(false)
  })
  it('в поиске есть все страницы, без повторов', () => {
    expect(new Set(PAGES.map((p) => p.to)).size).toBe(PAGES.length)
    expect(PAGES.map((p) => p.to)).toContain('/journal')
  })
})
