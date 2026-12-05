import { describe, expect, it } from 'vitest'
import { FAILURES } from '@contract'
import { FAILURE_TEXT } from './failure'

describe('FAILURE_TEXT', () => {
  it('у каждого вида из закрытого списка есть подпись и «что делает система», лишних нет', () => {
    expect(Object.keys(FAILURE_TEXT).sort()).toEqual([...FAILURES].sort())
    for (const f of FAILURES) expect(FAILURE_TEXT[f].title && FAILURE_TEXT[f].does).toBeTruthy()
  })
})
