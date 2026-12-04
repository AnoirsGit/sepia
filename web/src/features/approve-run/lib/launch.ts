import type { Api, NewRun, Quote, Run } from '@contract'

/** Оценка выше лимита: такой прогон сам не пойдёт, ему нужно «да» человека. Лимит называет сервер, в оценке. */
export function overBudget(quote: Quote): boolean {
  return quote.credits > quote.budget
}

/**
 * Поставить прогон. Лимит форма не трогает: дороже лимита — сервер создаёт прогон ждать согласия.
 *
 * `shown` — оценка, которую человек видел, нажимая кнопку. Если она была выше лимита, кнопка называлась
 * «Разрешить и запустить», и это его «да»: согласие уходит сразу, на отпечаток этой оценки. Сервер сверит
 * отпечаток с тем, что запускается на самом деле; не совпало — откажет, и прогон останется ждать на своей
 * странице. Оценку не показывали (`null`) или она была в лимите — согласия не было, и мы его не выдумываем.
 */
export async function launchRun(api: Pick<Api, 'createRun' | 'approveRun'>, req: NewRun, shown: Quote | null): Promise<Run> {
  const run = await api.createRun(req)
  if (run.status !== 'waiting_approval' || !shown || !overBudget(shown)) return run
  // Согласие не прошло (запуск изменился, связь оборвалась) — прогон уже создан и ждёт. Отдаём его, а не ошибку:
  // с ошибкой форма осталась бы открытой, и повторное нажатие поставило бы второй такой же прогон.
  try { return await api.approveRun(run.id, shown.paramsHash) } catch { return run }
}
