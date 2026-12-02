// Аренда прогона: взять, продлить, закончить. Это весь урок 01 в одном файле.
//
// Главное правило: каждая запись воркера в прогон — условная. В WHERE стоят его имя (lease_owner) и номер
// попытки (attempt). Если прогон уже забрал другой воркер, условие не совпадёт, запрос изменит 0 строк — и
// опоздавший узнает об этом из rowCount, ничего не испортив. Это «ограждающий номер» (fencing token).
import type pg from 'pg'
import { addEvent } from './runs.ts'

/** Что воркер держит на руках, пока ведёт прогон. Без attempt нельзя отличить себя от себя же прошлого. */
export interface Lease {
  runId: string
  owner: string
  attempt: number
}

/**
 * Взять один прогон: свободный (queued) или брошенный (running/cancelling с истёкшей арендой).
 *
 * - `FOR UPDATE` блокирует выбранную строку до конца транзакции — второй воркер её не возьмёт.
 * - `SKIP LOCKED` — второй воркер не ждёт, а берёт следующую свободную строку.
 * - `LIMIT 1` — иначе один воркер заберёт себе всю очередь.
 * - `attempt + 1` — новый ограждающий номер: всё, что напишет прежний владелец, теперь не совпадёт.
 *
 * Возвращает null, если брать нечего.
 */
export async function claim(pool: pg.Pool, owner: string, leaseSeconds: number): Promise<Lease | null> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const { rows } = await c.query<{ id: string; attempt: number; was: string }>(
      `WITH picked AS (
         SELECT id, status AS was FROM runs
         WHERE status = 'queued' OR (status IN ('running', 'cancelling') AND lease_until < now())
         ORDER BY created_at
         FOR UPDATE SKIP LOCKED
         LIMIT 1)
       UPDATE runs r SET
         status = CASE WHEN r.status = 'queued' THEN 'running' ELSE r.status END,
         lease_owner = $1,
         lease_until = now() + make_interval(secs => $2),
         attempt = r.attempt + 1,
         updated_at = now()
       FROM picked WHERE r.id = picked.id
       RETURNING r.id, r.attempt, picked.was`,
      [owner, leaseSeconds],
    )
    const row = rows[0]
    if (row) {
      // Подобран брошенный — это отдельное событие: в журнале видно, что прежний воркер умер.
      await addEvent(c, row.id, row.was === 'queued' ? 'run.claimed' : 'run.reclaimed', { owner, attempt: row.attempt })
    }
    await c.query('COMMIT')
    return row ? { runId: row.id, owner, attempt: row.attempt } : null
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/** Пульс: продлить аренду. false — аренду уже забрали, работу надо бросить. */
export async function heartbeat(pool: pg.Pool, lease: Lease, leaseSeconds: number): Promise<boolean> {
  const r = await pool.query(
    `UPDATE runs SET lease_until = now() + make_interval(secs => $4), updated_at = now()
     WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status IN ('running', 'cancelling')`,
    [lease.runId, lease.owner, lease.attempt, leaseSeconds],
  )
  return r.rowCount === 1
}

/**
 * Закончить прогон. Сначала условное обновление строки прогона, потом событие — в одной транзакции.
 * Если обновление не прошло (rowCount 0), события нет: опоздавший не пишет в чужой журнал.
 */
export async function finish(pool: pg.Pool, lease: Lease, outcome: { status: 'succeeded' | 'failed'; error?: string }): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE runs SET status = $4, error = $5, lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status = 'running'`, // ← вот строка, которая не пускает опоздавшего
      [lease.runId, lease.owner, lease.attempt, outcome.status, outcome.error ?? null],
    )
    if (r.rowCount === 1) await addEvent(c, lease.runId, outcome.status === 'succeeded' ? 'run.succeeded' : 'run.failed', { owner: lease.owner, attempt: lease.attempt, ...(outcome.error ? { error: outcome.error } : {}) })
    await c.query('COMMIT')
    return r.rowCount === 1
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}
