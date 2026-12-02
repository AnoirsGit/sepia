import { describe, expect, it } from 'vitest'
import { createMockApi } from './mock'

describe('подделка исполнителя', () => {
  it('«Запустить» будит спящий ComfyUI: запускается, потом работает', async () => {
    let t = 1_000_000
    const api = createMockApi({ now: () => t, chaos: { died: 0, unknown: 0 } })
    await api.setHold(new Date(t + 1000).toISOString()) // чтобы уйти из ready
    await api.setHold(null)
    expect((await api.executor()).state).toBe('sleeping')
    expect((await api.setDesired('up')).state).toBe('starting')
    t += 5000
    expect((await api.executor()).state).toBe('ready')
  })
  it('пауза держит прогоны с причиной «пауза до …», снятие — возвращает автоматику', async () => {
    const api = createMockApi({ now: () => Date.now(), chaos: { died: 0, unknown: 0 } })
    const until = new Date(Date.now() + 3600_000).toISOString()
    const ex = await api.setHold(until)
    expect(ex.state).toBe('held')
    expect(ex.desired).toBe('hold')
    expect(ex.reason).toMatch(/^пауза до \d\d:\d\d$/)
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png'] })
    expect((await api.getRun(run.id)).run.reason).toMatch(/^пауза до \d\d:\d\d$/)
    expect((await api.setHold(null)).desired).toBe('auto')
  })
  it('очередь: чужая задача помечена, проценты — только у нашей', async () => {
    const api = createMockApi({ now: () => Date.now(), chaos: { died: 0, unknown: 0 } })
    const q = await api.comfyQueue()
    expect(q.running.every((j) => j.source !== 'sepia' || j.progress != null)).toBe(true)
    expect([...q.running, ...q.pending].filter((j) => j.source === 'чужая').every((j) => j.progress === undefined && j.runId === undefined)).toBe(true)
    expect(q.pending.some((j) => j.source === 'чужая')).toBe(true)
  })
})
