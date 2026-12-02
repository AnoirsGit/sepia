import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ComfyBatch, ComfyResult, RunDetail } from '@contract'
import { appendBatches, batchCount, batchTitle, composeLink, loadSource, mergeByTime, parsePc, saveSource } from './feed'

const item = (name: string, mtime: string, folder = ''): ComfyResult => ({ fsItem: `fs:comfy/${folder ? folder + '/' : ''}${name}`, name, folder, mtime, size: 1, kind: 'image', thumb: '/t', file: '/f' })
const batch = (folder: string, ...items: ComfyResult[]): ComfyBatch => ({ id: folder + items[0]!.mtime, folder, at: items[0]!.mtime, items })
const run = (id: string, updatedAt: string) => ({ run: { id, updatedAt } }) as unknown as RunDetail

describe('лента: смесь по времени', () => {
  it('прогоны и пачки идут по времени, свежее сверху; при равенстве прогон sepia выше', () => {
    const e = mergeByTime(
      [run('r1', '2026-12-02T10:00:00Z'), run('r2', '2026-12-02T12:00:00Z')],
      [batch('', item('a.png', '2026-12-02T11:00:00Z')), batch('x', item('b.png', '2026-12-02T12:00:00Z'))],
    )
    expect(e.map((x) => (x.kind === 'run' ? x.detail.run.id : x.batch.folder))).toEqual(['r2', 'x', '', 'r1'])
  })
  it('пусто с одной стороны — остаётся другая', () => {
    expect(mergeByTime([], [])).toEqual([])
    expect(mergeByTime([run('r', '2026-12-02T10:00:00Z')], []).map((x) => x.kind)).toEqual(['run'])
  })
})

describe('пачки в показе', () => {
  it('заголовок: папка и время; корень — «output»', () => {
    expect(batchTitle({ folder: 'портреты', at: new Date(2026, 11, 2, 14, 5).toISOString() })).toBe('ComfyUI · портреты · 14:05')
    expect(batchTitle({ folder: '', at: new Date(2026, 11, 2, 9, 3).toISOString() })).toBe('ComfyUI · output · 09:03')
  })
  it('счёт по-русски', () => {
    const n = (k: number) => batchCount(Array.from({ length: k }, () => item('a', 'x')))
    expect([1, 2, 5, 11, 21, 22].map(n)).toEqual(['1 файл', '2 файла', '5 файлов', '11 файлов', '21 файл', '22 файла'])
  })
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

describe('переход в полосу постановки', () => {
  it('ссылка и разбор туда-обратно, русские папки и пробелы целы', () => {
    const r = item('a b.png', '2026-12-02T10:00:00Z', 'портреты')
    const link = composeLink(r, 'upscale')
    const q = new URLSearchParams(link.slice(2))
    expect(q.get('pipeline')).toBe('upscale')
    expect(parsePc(q.get('pc'))).toEqual({ root: 'comfy', dir: 'портреты', name: 'a b.png' })
    expect(new URLSearchParams(composeLink(r).slice(2)).has('pipeline')).toBe(false)
  })
  it('мусор вместо pc — null', () => {
    expect(parsePc(null)).toBeNull()
    expect(parsePc('comfy')).toBeNull()
    expect(parsePc('comfy//a.png')).toBeNull()
  })
})

describe('источник ленты в localStorage', () => {
  const stash = new Map<string, string>()
  const set = (v: unknown) => Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: v })
  beforeEach(() => {
    stash.clear()
    set({ getItem: (k: string) => stash.get(k) ?? null, setItem: (k: string, v: string) => void stash.set(k, v) })
  })
  afterEach(() => { Reflect.deleteProperty(globalThis, 'localStorage') })
  it('по умолчанию sepia; сохранённое читается; мусор — sepia', () => {
    expect(loadSource()).toBe('sepia')
    saveSource('all')
    expect(loadSource()).toBe('all')
    stash.set('sepia.feed.source', 'что-то')
    expect(loadSource()).toBe('sepia')
  })
  it('хранилище бросает — без падения', () => {
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('закрыто') } })
    expect(loadSource()).toBe('sepia')
    expect(() => saveSource('comfy')).not.toThrow()
  })
})
