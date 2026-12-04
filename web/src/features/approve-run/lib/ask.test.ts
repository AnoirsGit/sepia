import { describe, expect, it } from 'vitest'
import type { RunDetail, RunEvent } from '@contract'
import { lastAsk } from './ask'

const ev = (id: number, type: RunEvent['type'], payload: Record<string, unknown> = {}): RunEvent => ({ id, runId: 'r', type, payload, createdAt: '2026-12-05T00:00:00Z' })
const detail = (events: RunEvent[]) => ({ events } as unknown as RunDetail)

describe('lastAsk', () => {
  it('берёт последний вопрос: отвечать на старый нельзя', () => {
    const d = detail([
      ev(1, 'run.queued'),
      ev(2, 'run.waiting_approval', { credits: 24, budget: 10, spent: 0, reason: 'оценка выше лимита', paramsHash: 'aaa' }),
      ev(3, 'run.waiting_approval', { credits: 24, budget: 10, spent: 0, reason: 'запуск изменился после вопроса', paramsHash: 'bbb' }),
    ])
    expect(lastAsk(d)).toEqual({ credits: 24, budget: 10, spent: 0, reason: 'запуск изменился после вопроса', paramsHash: 'bbb' })
  })
  it('без вопроса или без отпечатка — спрашивать не о чем', () => {
    expect(lastAsk(detail([ev(1, 'run.queued')]))).toBeNull()
    expect(lastAsk(detail([ev(2, 'run.waiting_approval', { credits: 400, budget: 100 })]))).toBeNull()
  })
})
