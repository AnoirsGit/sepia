import { describe, expect, it } from 'vitest'
import type { NewRun } from '@contract'
import { createMockApi, DEFAULT_BUDGET } from '@/shared/api/mock'
import { launchRun, overBudget } from './launch'

const cheap: NewRun = { pipelineId: 'upscale', params: { model: '4x-UltraSharp.pth' }, items: ['a.png'] }
const names = (n: number) => Array.from({ length: n }, (_, i) => `f${i}.png`)

describe('launchRun', () => {
  it('оценка в лимите — прогон сразу в очереди, лимит никто не поднимал', async () => {
    const api = createMockApi()
    const quote = await api.quote(cheap)
    expect(overBudget(quote)).toBe(false)
    const run = await launchRun(api, cheap, quote)
    expect(run.status).toBe('queued')
    expect(run.budgetCredits).toBe(DEFAULT_BUDGET)
  })

  it('оценка выше лимита, а форма согласия не спрашивала — прогон ждёт согласия, а не идёт молча', async () => {
    const api = createMockApi()
    const req = { ...cheap, items: names(60) }
    const quote = await api.quote(req)
    expect(overBudget(quote)).toBe(true)
    const run = await launchRun(api, req, null)
    expect(run.status).toBe('waiting_approval')
    expect(run.budgetCredits).toBe(DEFAULT_BUDGET)
  })

  it('человек нажал «Разрешить и запустить» на показанной оценке — согласие уходит на её отпечаток', async () => {
    const api = createMockApi()
    const req = { ...cheap, items: names(60) }
    const quote = await api.quote(req)
    const run = await launchRun(api, req, quote)
    expect(run.status).toBe('queued')
    const { events } = await api.getRun(run.id)
    expect(events.map((e) => e.type)).toEqual(['run.queued', 'run.waiting_approval', 'run.approved'])
    expect(events.at(-1)?.payload.paramsHash).toBe(quote.paramsHash)
  })

  it('оценка, которую видел человек, была в лимите, а сервер насчитал больше — согласия не было, прогон ждёт', async () => {
    const api = createMockApi()
    const shown = await api.quote(cheap) // человек видел дешёвую оценку
    const run = await launchRun(api, { ...cheap, items: names(60) }, shown)
    expect(run.status).toBe('waiting_approval')
  })

  it('согласие не прошло — прогон не теряется и не ставится второй раз: он ждёт на своей странице', async () => {
    const mock = createMockApi()
    const req = { ...cheap, items: names(60) }
    const quote = await mock.quote(req)
    let created = 0
    const api = {
      createRun: async (r: NewRun) => { created++; return mock.createRun(r) },
      approveRun: async () => { throw new Error('запуск изменился после вопроса') },
    }
    const run = await launchRun(api, req, quote)
    expect(run.status).toBe('waiting_approval')
    expect(created).toBe(1)
  })
})
