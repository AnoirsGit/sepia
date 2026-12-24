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

describe('eventText: ожидание памяти карты (шаг 9в)', () => {
  it('своё событие и свои слова: причина от воркера — как есть, без «жду ComfyUI»', () => {
    const why = 'жду память карты: нужно 4 ГБ, свободно 1 из 16 ГБ'
    expect(eventText('run.waiting_memory', { reason: why, since: '2026-12-11T12:00:00Z' })).toBe(why)
    expect(eventText('step.waiting_lock', { seq: 1, reason: 'жду общий замок карты' })).toBe('шаг 1: жду общий замок карты')
    expect(eventText('step.cooling', { seq: 1, reason: 'карта отдыхает ещё 5 с' })).toBe('шаг 1: карта отдыхает ещё 5 с')
    expect(eventText('step.cooled', { seq: 1, pauseSeconds: 5.2 })).toBe('шаг 1: карта отдохнула, ждали 5.2 с')
    expect(eventText('step.started', { seq: 1 })).toBe('шаг 1: программа пошла')
    expect(eventText('run.memory_back', {})).toBe('памяти карты хватает — причина ожидания снята')
  })
})
