import { describe, expect, it } from 'vitest'
import type { ComfyQueue, GpuStatus, Run } from '@contract'
import { deepKey, seenQueue, withOld } from './sources'

const NOW = new Date(2026, 11, 2, 20, 0, 0).getTime()
const run = (id: string, p: Partial<Run>): Run => ({ id, pipelineId: 'up', status: 'queued', position: null, createdAt: new Date(NOW).toISOString(), ...p }) as unknown as Run

describe('лента короче очереди', () => {
  const at = (s: number) => new Date(NOW - s * 1000).toISOString()
  const recent = [run('c', { createdAt: at(10) }), run('b', { createdAt: at(20) })]
  it('старые прогоны добираем из полного списка; что лента знает — берём у неё, она свежее', () => {
    const all = [run('c', { createdAt: at(10), status: 'waiting_approval' }), run('b', { createdAt: at(20) }), run('a', { createdAt: at(30) })]
    expect(withOld(recent, all, 2).map((r) => [r.id, r.status])).toEqual([['c', 'queued'], ['b', 'queued'], ['a', 'queued']])
  })
  it('пропал из ленты не по возрасту — его убрали: обратно не возвращаем', () => {
    expect(withOld(recent, [run('hidden', { createdAt: at(15) })], 2)).toEqual(recent)
  })
  it('лента не полна — старее в ней ничего нет', () => {
    expect(withOld(recent, [run('a', { createdAt: at(30) })], 30)).toEqual(recent)
    expect(deepKey(recent, recent, 30, NOW)).toBeNull()
  })
  it('перечитываем список, когда очередь сдвинулась, а не по таймеру', () => {
    const key = deepKey(recent, recent, 2, NOW)
    expect(key).not.toBeNull()
    expect(deepKey(recent, recent, 2, NOW + 60_000)).toBe(key)
    expect(deepKey([recent[0]!, { ...recent[1]!, status: 'running' }], recent, 2, NOW)).not.toBe(key)
    expect(deepKey([{ ...recent[0]!, position: 1 }, recent[1]!], recent, 2, NOW)).not.toBe(key)
  })
  it('за краем ленты кто-то стоит или идёт: его ход лента не принесёт — раз в 15 секунд', () => {
    const all = [...recent, run('a', { createdAt: at(30), status: 'running' })]
    expect(deepKey(recent, all, 2, NOW + 16_000)).not.toBe(deepKey(recent, all, 2, NOW))
  })
})

describe('что известно об очереди ComfyUI без нового вопроса', () => {
  const gpu = (p: Partial<GpuStatus>): GpuStatus => ({ comfy: 'up', device: null, vramTotalMb: null, vramFreeMb: null, queueRunning: 0, queuePending: 0, ...p })
  const snap: ComfyQueue = {
    state: 'ready', at: null,
    running: [{ id: 'j1', status: 'running', source: 'sepia', createdAt: null, runId: 'a', progress: { value: 1, max: 2, percent: 50 } }],
    pending: [{ id: 'j2', status: 'pending', source: 'чужая', createdAt: null }],
  }
  it('по счётчикам пусто — так и есть, старому снимку не верим', () => expect(seenQueue(gpu({}), snap, false)).toMatchObject({ running: [], pending: [] }))
  it('идёт своё, и за ним никого — спрашивать не о чем', () => expect(seenQueue(gpu({ queueRunning: 1 }), snap, true)).toBeNull())
  it('кто-то ждёт или карта занята непонятно кем — снимок, но без процентов: они уже устарели', () => {
    expect(seenQueue(gpu({ queueRunning: 1, queuePending: 1 }), snap, true)).toEqual({ ...snap, running: [{ ...snap.running[0], progress: undefined }] })
    expect(seenQueue(gpu({ queueRunning: 1 }), snap, false)?.running).toHaveLength(1)
  })
  it('ComfyUI не отвечает — не знаем', () => {
    expect(seenQueue(gpu({ comfy: 'down' }), snap, false)).toBeNull()
    expect(seenQueue(null, snap, false)).toBeNull()
  })
})
