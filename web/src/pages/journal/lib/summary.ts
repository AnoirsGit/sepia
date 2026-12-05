import type { Journal } from '@contract'
import { countWord, formatDuration } from '@/shared/lib/format'

/**
 * Пять чисел урока 06 словами: что, сколько и из чего получилось. Доля без знаменателя и цена без «вместе с
 * браком» вводят в заблуждение, поэтому пояснение — часть числа.
 */
export function summaryRows(j: Journal): Array<{ what: string; value: string; note: string }> {
  const r = j.runs
  return [
    {
      what: 'Прогонов',
      value: String(r.total),
      note: [`готово ${r.succeeded}`, `упало ${r.failed}`, `остановлено ${r.cancelled}`, r.open ? `идут или ждут ${r.open}` : ''].filter(Boolean).join(' · '),
    },
    {
      what: 'Доля выполненных',
      value: j.doneShare === null ? '—' : `${Math.round(j.doneShare * 100)}%`,
      note: j.doneShare === null ? 'считать не из чего' : `${r.succeeded} из ${j.counted}: остановленные человеком и ещё идущие не считаются`,
    },
    {
      what: 'Карта',
      value: formatDuration(j.gpuSeconds),
      note: j.costPerDone === null ? 'выполненных нет' : `${formatDuration(j.costPerDone)} на выполненный — вместе с упавшими и остановленными`,
    },
    {
      what: 'Время до «готово»',
      value: j.timeToDone ? formatDuration(j.timeToDone.p50) : '—',
      note: j.timeToDone
        ? `половина прогонов быстрее; 95 из 100 — быстрее ${formatDuration(j.timeToDone.p95)} (по ${countWord(j.timeToDone.n, 'прогону', 'прогонам', 'прогонам')}, с ожиданием в очереди)`
        : 'выполненных нет',
    },
    {
      what: 'Спросили человека',
      value: String(j.asked),
      note: `согласие на цену или «исход неизвестен»; шагов, отправленных в ComfyUI повторно, — ${j.resubmitted}`,
    },
  ]
}
