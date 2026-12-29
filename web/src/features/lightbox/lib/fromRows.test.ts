import { describe, expect, it } from 'vitest'
import type { Row, Tile } from '@/entities/run/lib/rows'
import { openAt, useLightbox } from '../model/store'
import { rowsToLightbox } from './fromRows'
import { move } from './nav'

const tile = (seq: number, cid: string): Tile => ({ id: `r:${seq}`, cid, label: `строка ${seq}`, kind: 'image', url: `/${seq}.png`, state: 'ready', media: null, path: null, gpuSeconds: 1, seq, runId: 'r', starred: false, error: null })

describe('лента → просмотр', () => {
  it('у картинок одного варианта разные ключи: открывается та, на которую нажали', () => {
    // Строки текста, каждая в двух видах: «масло» в ряду дважды.
    const rows: Row[] = [{ name: 'r', title: 'Картинка по словам', tiles: [tile(1, 'oil'), tile(2, 'anime'), tile(3, 'oil')] }]
    const files = rowsToLightbox(rows)
    openAt(files, 'r', 'r:3')
    expect(useLightbox.getState().pos).toEqual({ file: 0, cand: 2 })
    expect(new Set(files[0]!.candidates.map((c) => c.key)).size).toBe(3)
  })
  it('вверх и вниз держит тот же вариант, а среди одинаковых — то же место', () => {
    const files = [['orig', 'x', 'x'], ['orig', 'x', 'x'], ['orig', 'x']].map((ids) => ({ candidates: ids.map((id) => ({ id })) }))
    expect(move({ file: 0, cand: 2 }, files, 'down')).toEqual({ file: 1, cand: 2 })
    expect(move({ file: 1, cand: 2 }, files, 'down')).toEqual({ file: 2, cand: 1 })
  })
})
