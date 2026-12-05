// npm run journal [-- <суток>] — журнал из живой базы таблицей в markdown: из неё собрана таблица сбоев в README.
// Только читает. 0 суток (по умолчанию) — за всё время.
import type pg from 'pg'
import { loadConfig } from '../config.ts'
import { createPool } from '../db.ts'
import { journal } from '../journal.ts'

const sec = (x: number) => `${Math.round(x * 10) / 10} с`

export async function print(pool: pg.Pool, days: number, out: (s: string) => void = console.log): Promise<void> {
  const j = await journal(pool, days)
  const from = (await pool.query<{ d: string | null }>("SELECT to_char(min(created_at), 'DD.MM.YYYY') AS d FROM runs WHERE $1::int = 0 OR created_at >= now() - make_interval(days => $1::int)", [days])).rows[0]!.d
  // Сколько карта отработала на то, что остановил человек (step.cancelled несёт секунды с шага 4).
  const stoppedSec = (await pool.query<{ s: number | null }>(
    `SELECT sum((e.payload->>'gpuSeconds')::float8) AS s FROM events e JOIN runs r ON r.id = e.run_id
     WHERE e.type = 'step.cancelled' AND ($1::int = 0 OR r.created_at >= now() - make_interval(days => $1::int))`, [days])).rows[0]!.s ?? 0
  const r = j.runs
  out(`${days ? `За ${days} сут.` : 'За всё время'}${from ? ` (с ${from})` : ''}: прогонов ${r.total} — готово ${r.succeeded}, упало ${r.failed}, остановлено ${r.cancelled}, идут или ждут ${r.open}.`)
  out(`Доля выполненных: ${j.doneShare === null ? '—' : `${Math.round(j.doneShare * 100)}% (${r.succeeded} из ${j.counted})`}. Карта: ${sec(j.gpuSeconds)}, на выполненный ${j.costPerDone === null ? '—' : sec(j.costPerDone)}.`)
  if (j.timeToDone) out(`Время до «готово»: p50 ${sec(j.timeToDone.p50)}, p95 ${sec(j.timeToDone.p95)} (ближайший ранг, ${j.timeToDone.n} прогонов). Спросили человека: ${j.asked}. Повторных отправок: ${j.resubmitted}.`)
  out('')
  out('| Вид сбоя | Шагов | Прогонов | Карта до сбоя | Последний случай |')
  out('|---|---|---|---|---|')
  for (const f of j.failures) out(`| \`${f.failure}\` | ${f.steps} | ${f.runs} | ${sec(f.gpuSeconds)} | ${f.last.at.slice(8, 10)}.${f.last.at.slice(5, 7)}: ${(f.last.error ?? '').split('\n')[0]!.slice(0, 90).replaceAll('|', '/')} |`)
  out('')
  out('| Что случалось, но провалом не стало | Прогонов |')
  out('|---|---|')
  out(`| ComfyUI не отвечал | ${j.incidents.comfyDown} |`)
  out(`| воркер умирал, прогон подобрал другой | ${j.incidents.reclaimed} |`)
  out(`| человек нажал «Стоп» (карта успела отработать ${sec(stoppedSec)}) | ${j.incidents.stopped} |`)
  out(`| дороже лимита, спросили согласия | ${j.incidents.overBudget} |`)
}

// Запускаем только как программу, а не при импорте из теста.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const pool = createPool(loadConfig().databaseUrl)
  try { await print(pool, Number(process.argv[2] ?? 0)) } finally { await pool.end() }
}
