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
  /** Прогон взят уже в состоянии `cancelling`: человек нажал «Стоп», а прежний воркер не успел довести отмену (шаг 4). */
  cancelling?: boolean
}

/** Работа остановлена по «Стоп», и провайдер это подтвердил: воркер заканчивает прогон как `cancelled`, а не `failed`. */
export class RunCancelled extends Error {
  constructor() { super('прогон остановлен по «Стоп»') }
}

/**
 * Взять один прогон: свободный (queued) или брошенный (running/cancelling с истёкшей арендой).
 * `cancelling` без аренды тоже берётся: так бывает, когда «Стоп» нажали у прогона в очереди, у которого задача
 * осталась на карте, — гасить её может только воркер (сервер ComfyUI не зовёт).
 *
 * - `FOR UPDATE` блокирует выбранную строку до конца транзакции — второй воркер её не возьмёт.
 * - `SKIP LOCKED` — второй воркер не ждёт, а берёт следующую свободную строку.
 * - `LIMIT 1` — иначе один воркер заберёт себе всю очередь.
 * - `attempt + 1` — новый ограждающий номер: всё, что напишет прежний владелец, теперь не совпадёт.
 *
 * Возвращает null, если брать нечего.
 */
export async function claim(pool: pg.Pool, owner: string, leaseSeconds: number, opts: { exclusive?: boolean } = {}): Promise<Lease | null> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    if (opts.exclusive) {
      // Одна карта — один прогон (шаг 1б). Замок на всё «посмотреть, нет ли живого, и взять»: без него два
      // воркера одновременно увидят «живых нет» и возьмут два разных прогона. Замок снимается с концом транзакции.
      await c.query('SELECT pg_advisory_xact_lock(7140)')
    }
    const { rows } = await c.query<{ id: string; attempt: number; was: string; owned: boolean }>(
      `WITH picked AS (
         SELECT id, status AS was, lease_owner IS NOT NULL AS owned FROM runs
         WHERE (status = 'queued' OR (status = 'running' AND lease_until < now())
                OR (status = 'cancelling' AND (lease_until IS NULL OR lease_until < now())))
           AND ($3::boolean IS NOT TRUE OR NOT EXISTS (
             SELECT 1 FROM runs live WHERE live.status IN ('running', 'cancelling') AND live.lease_until >= now()))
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
       RETURNING r.id, r.attempt, picked.was, picked.owned`,
      [owner, leaseSeconds, opts.exclusive ?? false],
    )
    const row = rows[0]
    if (row) {
      // Подобран брошенный — это отдельное событие: в журнале видно, что прежний воркер умер.
      await addEvent(c, row.id, row.owned ? 'run.reclaimed' : 'run.claimed', { owner, attempt: row.attempt })
    }
    await c.query('COMMIT')
    return row ? { runId: row.id, owner, attempt: row.attempt, ...(row.was === 'cancelling' ? { cancelling: true } : {}) } : null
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
 *
 * Гонка «стоп» и «готово» (урок 04, п. 5) решается тем же условием: `succeeded` пишется только из `running`.
 * Если «Стоп» успел перевести прогон в `cancelling`, это обновление изменит 0 строк — и воркер идёт путём отмены
 * (`finishCancelled`). `failed` разрешён из обоих состояний: «провайдер не подтвердил остановку» — тоже провал.
 */
export async function finish(pool: pg.Pool, lease: Lease, outcome: { status: 'succeeded' | 'failed'; error?: string }): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE runs SET status = $4, error = $5, lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3
         AND (status = 'running' OR ($4 = 'failed' AND status = 'cancelling'))`, // ← вот строка, которая не пускает опоздавшего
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

/**
 * Отпустить прогон, не закончив: назад в очередь, аренда снята. Тот же ограждающий номер, что у finish
 * (id, владелец, попытка, статус running) — опоздавший отпустить чужой прогон не может.
 *
 * Для случая «нет связи с ComfyUI»: это не провал. Номер попытки НЕ откатываем: он и есть ограждающий —
 * вернув его назад, мы дали бы следующему владельцу номер, который уже носил опоздавший. Лимита попыток в sepia
 * нет, так что отпущенное «не сгорает»: счётчик только растёт и считает, сколько раз прогон брали.
 * Событие пишется в той же транзакции; не совпало условие — события нет.
 */
export async function release(pool: pg.Pool, lease: Lease, reason: string): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE runs SET status = 'queued', lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status = 'running'`,
      [lease.runId, lease.owner, lease.attempt],
    )
    if (r.rowCount === 1) await addEvent(c, lease.runId, 'run.waiting_comfy', { owner: lease.owner, attempt: lease.attempt, reason, since: new Date().toISOString() })
    await c.query('COMMIT')
    return r.rowCount === 1
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/**
 * Записать шаг — тоже под ограждающим номером. Сначала строка прогона (условно, по аренде), потом шаг, потом
 * событие — в одной транзакции. Аренду забрали — ничего не пишется, возвращается false.
 */
export async function writeStep(
  pool: pg.Pool,
  lease: Lease,
  seq: number,
  set: { status: string; providerJobId?: string | null; submissions?: number; result?: unknown; error?: string | null },
  event: { type: Parameters<typeof addEvent>[2]; payload?: Record<string, unknown> } | null, // null — запись без события (намерение отправить)
  spentSeconds = 0,
): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE runs SET spent_credits = spent_credits + $4, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3`,
      [lease.runId, lease.owner, lease.attempt, Math.ceil(spentSeconds)], // 1 кредит = 1 секунда карты, вверх
    )
    if (r.rowCount === 1) {
      await c.query(
        `UPDATE steps SET status = $3,
           provider_job_id = COALESCE($4, provider_job_id),
           result = COALESCE($5, result),
           error = $6,
           submissions = COALESCE($7, submissions),
           updated_at = now()
         WHERE run_id = $1 AND seq = $2`,
        [lease.runId, seq, set.status, set.providerJobId ?? null, set.result === undefined ? null : JSON.stringify(set.result), set.error ?? null, set.submissions ?? null],
      )
      if (event) await addEvent(c, lease.runId, event.type, { seq, ...(event.payload ?? {}) })
    }
    await c.query('COMMIT')
    return r.rowCount === 1
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/**
 * Записать в журнал шаг плана (seq 0, вид `plan`) — один раз на прогон, под тем же ограждающим номером, что и writeStep.
 * Возвращает то, что лежит в журнале ПОСЛЕ записи: если план уже записал прежний воркер, вернётся его план, а не наш
 * (ON CONFLICT DO NOTHING). null — аренды больше нет.
 */
export async function journalPlan(pool: pg.Pool, lease: Lease, result: { files: unknown[] }): Promise<{ kind: string; result: unknown } | null> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query('UPDATE runs SET updated_at = now() WHERE id = $1 AND lease_owner = $2 AND attempt = $3', [lease.runId, lease.owner, lease.attempt])
    if (r.rowCount !== 1) { await c.query('COMMIT'); return null }
    const ins = await c.query(
      `INSERT INTO steps (run_id, seq, kind, status, idempotency_key, result) VALUES ($1, 0, 'plan', 'succeeded', $2, $3)
       ON CONFLICT (run_id, seq) DO NOTHING`,
      [lease.runId, `${lease.runId}:0`, JSON.stringify(result)],
    )
    if (ins.rowCount === 1) await addEvent(c, lease.runId, 'run.planned', { files: result.files.length })
    const { rows } = await c.query<{ kind: string; result: unknown }>('SELECT kind, result FROM steps WHERE run_id = $1 AND seq = 0', [lease.runId])
    await c.query('COMMIT')
    return rows[0]!
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/**
 * Закончить отменённый прогон: `cancelling → cancelled` под ограждающим номером. Шаги, до которых не дошли
 * (`pending`), в той же транзакции получают `cancelled` — чтобы после «Стоп» не осталось шагов «ждёт».
 * Шаги, которые были на карте, к этому моменту уже разобраны исполнителем (остановлены, досчитаны или `unknown`).
 * false — прогон не в `cancelling` или аренда не наша: ничего не меняется и событие не пишется.
 */
export async function finishCancelled(pool: pg.Pool, lease: Lease): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query<{ spent_credits: number }>(
      `UPDATE runs SET status = 'cancelled', lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status = 'cancelling' RETURNING spent_credits`,
      [lease.runId, lease.owner, lease.attempt],
    )
    if (r.rowCount === 1) {
      const skipped = await c.query(
        `UPDATE steps SET status = 'cancelled', error = 'прогон остановлен до этого шага', updated_at = now()
         WHERE run_id = $1 AND seq > 0 AND status = 'pending'`, [lease.runId])
      await addEvent(c, lease.runId, 'run.cancelled', { owner: lease.owner, attempt: lease.attempt, spentCredits: r.rows[0]!.spent_credits, notStarted: skipped.rowCount ?? 0 })
    }
    await c.query('COMMIT')
    return r.rowCount === 1
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}
