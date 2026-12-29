import type { Journal } from '@contract'
import { countWord, formatDuration } from '@/shared/lib/format'

/**
 * Главные числа журнала словами: что, сколько и из чего получилось. Доля без «из скольких» и цена без «вместе с
 * неудачными» вводят в заблуждение, поэтому пояснение — часть числа.
 */
export function summaryTiles(j: Journal): Array<{ what: string; value: string; note: string }> {
  const r = j.runs
  const some = (word: string, n: number) => (n ? `${word} ${n}` : '')
  return [
    {
      what: 'Прогонов',
      value: String(r.total),
      note: [some('готово', r.succeeded), some('упало', r.failed), some('остановлено', r.cancelled), some('идут или ждут', r.open)].filter(Boolean).join(' · '),
    },
    {
      what: 'Дошли до конца',
      value: j.doneShare === null ? '—' : `${Math.round(j.doneShare * 100)}%`,
      note: j.doneShare === null ? 'считать пока не из чего' : `${r.succeeded} из ${j.counted}; остановленные тобой и ещё идущие не в счёт`,
    },
    {
      what: 'Видеокарта работала',
      value: formatDuration(j.gpuSeconds),
      note: j.costPerDone === null ? 'готовых пока нет' : `по ${formatDuration(j.costPerDone)} на каждый готовый — вместе с неудачными`,
    },
    {
      what: 'Ждать готового',
      value: j.timeToDone ? formatDuration(j.timeToDone.p50) : '—',
      note: j.timeToDone
        ? `вместе с очередью. Половина готова быстрее, 95 из 100 — за ${formatDuration(j.timeToDone.p95)}; по ${countWord(j.timeToDone.n, 'прогону', 'прогонам', 'прогонам')}`
        : 'готовых пока нет',
    },
  ]
}

/**
 * Заминки, которые прогон не сломали, и вопросы к человеку. Чего не было — того в списке нет; остановленные руками уже
 * названы среди главных чисел.
 */
export function incidentRows(j: Journal): Array<{ what: string; count: string }> {
  const runs = (n: number) => countWord(n, 'прогон', 'прогона', 'прогонов')
  const rows: Array<[string, number, (n: number) => string]> = [
    ['ComfyUI не отвечал — прогон подождал в очереди, а не упал', j.incidents.comfyDown, runs],
    ['Обработчик падал или перезапускался — прогон продолжился с того же шага', j.incidents.reclaimed, runs],
    ['Задача в ComfyUI пропала — шаг отправили ещё раз', j.resubmitted, (n) => countWord(n, 'шаг', 'шага', 'шагов')],
    ['Вышло дороже лимита — sepia спросила согласия', j.incidents.overBudget, runs],
    // `asked` — прогоны с любым вопросом к человеку; без дорогих остаются те, где исход шага неизвестен.
    ['Чем кончился шаг, неизвестно — sepia спросила, что делать', Math.max(0, j.asked - j.incidents.overBudget), runs],
  ]
  return rows.filter(([, n]) => n > 0).map(([what, n, unit]) => ({ what, count: unit(n) }))
}
