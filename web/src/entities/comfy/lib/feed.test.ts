import { describe, expect, it } from 'vitest'
import type { ComfyBatch, ComfyResult } from '@contract'
import { appendBatches, parsePc } from './feed'

const item = (name: string, mtime: string, folder = ''): ComfyResult => ({ fsItem: `fs:comfy/${folder ? folder + '/' : ''}${name}`, name, folder, mtime, size: 1, kind: 'image', thumb: '/t', file: '/f' })
const batch = (folder: string, ...items: ComfyResult[]): ComfyBatch => ({ id: folder + items[0]!.mtime, folder, at: items[0]!.mtime, items })

describe('пачки в показе', () => {
  it('следующая страница достраивает пачку, оборванную на границе, и не плодит повторов', () => {
    const a = batch('', item('3.png', '2026-12-02T10:00:20Z'), item('2.png', '2026-12-02T10:00:10Z'))
    const more = [batch('', item('2.png', '2026-12-02T10:00:10Z'), item('1.png', '2026-12-02T10:00:00Z')), batch('old', item('z.png', '2026-12-01T10:00:00Z', 'old'))]
    const r = appendBatches([a], more)
    expect(r.map((b) => b.items.map((i) => i.name))).toEqual([['3.png', '2.png', '1.png'], ['z.png']])
  })
  it('другая папка с близким временем — отдельная пачка', () => {
    const r = appendBatches([batch('', item('a.png', '2026-12-02T10:00:20Z'))], [batch('x', item('b.png', '2026-12-02T10:00:10Z', 'x'))])
    expect(r).toHaveLength(2)
  })
})

describe('переход в панель задания', () => {
  it('русские папки и пробелы переживают адрес', () => {
    const q = new URLSearchParams(new URLSearchParams({ pc: 'comfy/портреты/a b.png' }).toString())
    expect(parsePc(q.get('pc'))).toEqual({ root: 'comfy', dir: 'портреты', name: 'a b.png' })
  })
  it('мусор вместо pc — null', () => {
    expect(parsePc(null)).toBeNull()
    expect(parsePc('comfy')).toBeNull()
    expect(parsePc('comfy//a.png')).toBeNull()
  })
})
