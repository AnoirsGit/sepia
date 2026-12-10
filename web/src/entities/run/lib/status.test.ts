import { describe, expect, it } from 'vitest'
import { createMockApi } from '@/shared/api/mock'
import { attemptNumber, eventText } from './status'

describe('attemptNumber', () => {
  it('«попытка» — подборы после падения воркера, а не захваты: двенадцать захватов без падений — попытка 1', () => {
    expect(attemptNumber({ reclaims: 0, attempt: 12 } as { reclaims: number })).toBe(1)
    expect(attemptNumber({ reclaims: 2, attempt: 3 } as { reclaims: number })).toBe(3)
  })

  it('в данных мока reclaims растёт ровно по событиям run.reclaimed', async () => {
    const api = createMockApi({ seedData: false, seed: 3, chaos: { died: 0.4, unknown: 0 } })
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: Array.from({ length: 10 }, (_, i) => `${i}.png`) })
    for (let i = 0; i < 400; i++) api.tick()
    const d = await api.getRun(run.id)
    const died = d.events.filter((e) => e.type === 'run.reclaimed').length
    expect(died).toBeGreaterThan(0)
    expect(d.run.reclaims).toBe(died)
    expect(attemptNumber(d.run)).toBe(died + 1)
  })
})

describe('eventText: повтор шага (шаг 13з)', () => {
  it('говорит, какая попытка упала, почему и чем будет следующая', () => {
    expect(eventText('step.retrying', { seq: 2, try: 1, failure: 'out_of_memory', how: 'ladder', rung: 1, values: { tile: 512 } }))
      .toBe('шаг 2: попытка 1 упала (out_of_memory) — повтор полегче, ступень 1: tile 512')
    expect(eventText('step.retrying', { seq: 1, try: 1, failure: 'execution_error', how: 'once' })).toBe('шаг 1: попытка 1 упала (execution_error) — повтор с теми же параметрами')
    expect(eventText('step.retrying', { seq: 1, try: 2, failure: 'provider_error', how: 'backoff', delayMs: 2500 })).toBe('шаг 1: попытка 2 упала (provider_error) — повтор через 2.5 с')
  })
})
