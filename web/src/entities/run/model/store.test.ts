import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunDetail } from '@contract'
import { api } from '@/shared/api'
import { useHistory } from './history'
import { hideRunNow, setStar, toggleStar, useRuns } from './store'

const detail = (id: string, starred: boolean) => ({ run: { id }, steps: [{ seq: 1, starred }, { seq: 2, starred: false }], events: [] }) as unknown as RunDetail
const starOf = (list: RunDetail[], id: string) => list.find((d) => d.run.id === id)?.steps[0]!.starred

beforeEach(() => {
  useRuns.setState({ feed: [detail('new', false)], runs: [detail('new', false).run], error: null })
  useHistory.setState({ list: [detail('new', false), detail('old', true)] })
})
afterEach(() => { vi.restoreAllMocks() })

describe('звезда: лента и история вместе', () => {
  it('прогон есть только в истории — звезда снимается, а не ставится второй раз', async () => {
    const call = vi.spyOn(api, 'starStep').mockResolvedValue()
    expect(await toggleStar('old', 1)).toBe(false)
    expect(call).toHaveBeenCalledWith('old', 1, false)
    expect(starOf(useHistory.getState().list, 'old')).toBe(false)
    expect(await toggleStar('old', 1)).toBe(true)
  })
  it('прогон и в ленте, и в истории — правятся оба', async () => {
    vi.spyOn(api, 'starStep').mockResolvedValue()
    await toggleStar('new', 1)
    expect([starOf(useRuns.getState().feed, 'new'), starOf(useHistory.getState().list, 'new')]).toEqual([true, true])
  })
  it('прогона нет нигде (открыт старый прогон по ссылке) — спрашиваем сервер, а не гадаем', async () => {
    vi.spyOn(api, 'getRun').mockResolvedValue(detail('ancient', true))
    const call = vi.spyOn(api, 'starStep').mockResolvedValue()
    expect(await toggleStar('ancient', 1)).toBe(false)
    expect(call).toHaveBeenCalledWith('ancient', 1, false)
  })
  it('сервер отказал — всё как было, и причина словами', async () => {
    vi.spyOn(api, 'starStep').mockRejectedValue(new Error('нет связи'))
    expect(await toggleStar('old', 1)).toBe(true)
    expect(starOf(useHistory.getState().list, 'old')).toBe(true)
    expect(useRuns.getState().error).toBeTruthy()
  })
  it('отметить несколько сразу: поставить можно и то, что уже стоит', async () => {
    vi.spyOn(api, 'starStep').mockResolvedValue()
    expect(await Promise.all([setStar('old', 1, true), setStar('new', 1, true)])).toEqual([true, true])
    expect(starOf(useRuns.getState().feed, 'new')).toBe(true)
  })
})

describe('убрать прогон', () => {
  it('пропадает и из ленты, и из истории', async () => {
    vi.spyOn(api, 'hideRun').mockResolvedValue()
    await hideRunNow('new')
    await hideRunNow('old')
    expect([useRuns.getState().feed, useRuns.getState().runs, useHistory.getState().list]).toEqual([[], [], []])
  })
})
