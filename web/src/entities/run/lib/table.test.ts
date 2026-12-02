import { describe, expect, it } from 'vitest'
import type { Row, Tile } from './rows'
import { tableLayout, wantsTable } from './table'

const t = (cid: string, extra: Partial<Tile> = {}): Tile => ({ id: cid, cid, label: cid === 'orig' ? 'оригинал' : cid.toUpperCase(), kind: 'image', url: 'u', state: 'ready', media: null, path: null, gpuSeconds: null, seq: cid === 'orig' ? null : 1, runId: 'r', starred: false, error: null, ...extra })
const row = (name: string, ...cids: string[]): Row => ({ name, title: name, tiles: ['orig', ...cids].map((c) => t(c)) })

describe('таблица «файл × вариант»', () => {
  it('один файл × один вариант — прежняя картинка, не таблица', () => {
    expect(wantsTable([row('a', 'x')])).toBe(false)
    expect(tableLayout([row('a', 'x')])).toBeNull()
  })
  it('несколько файлов или несколько вариантов — таблица', () => {
    expect(wantsTable([row('a', 'x'), row('b', 'x')])).toBe(true)
    expect(wantsTable([row('a', 'x', 'y')])).toBe(true)
  })
  it('ряд сидов без оригинала и «только отмеченные» (оригинал убран) — не таблица', () => {
    expect(wantsTable([{ name: 'r', title: 'r', tiles: [t('1'), t('2')] }])).toBe(false)
    expect(wantsTable([{ name: 'a', title: 'a', tiles: [t('x'), t('y')] }])).toBe(false)
    expect(wantsTable([])).toBe(false)
  })
  it('столбцы — варианты по порядку появления, ячейки выровнены по ним, пропуск — null', () => {
    const l = tableLayout([row('a', 'x', 'y'), row('b', 'y')])!
    expect(l.cols.map((c) => c.cid)).toEqual(['x', 'y'])
    expect(l.rows[0]!.cells.map((c) => c?.cid)).toEqual(['x', 'y'])
    expect(l.rows[1]!.cells.map((c) => c?.cid ?? null)).toEqual([null, 'y'])
    expect(l.rows[1]!.orig.cid).toBe('orig')
  })
  it('без сравнения у всех файлов один общий столбец «результат»', () => {
    const l = tableLayout([row('a', 'result'), row('b', 'result')])!
    expect(l.cols).toHaveLength(1)
    expect(l.rows.map((r) => r.cells[0]!.cid)).toEqual(['result', 'result'])
  })
})
