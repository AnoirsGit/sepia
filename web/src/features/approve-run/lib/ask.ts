import type { RunDetail } from '@contract'

/** Вопрос сервера человеку: сколько секунд карты нужно прогону всего, сколько разрешено сейчас и почему он спрашивает. */
export interface Ask { credits: number; budget: number; spent: number; reason: string; paramsHash: string }

/** Последний вопрос по прогону. Он лежит событием `run.waiting_approval`: отвечать можно только на последний. */
export function lastAsk(detail: RunDetail): Ask | null {
  const e = detail.events.filter((x) => x.type === 'run.waiting_approval').at(-1)
  if (!e) return null
  const p = e.payload
  if (typeof p.paramsHash !== 'string' || typeof p.credits !== 'number') return null
  return { credits: p.credits, budget: Number(p.budget) || 0, spent: Number(p.spent) || 0, reason: typeof p.reason === 'string' ? p.reason : 'оценка выше лимита', paramsHash: p.paramsHash }
}
