// Аренда прогона: взять, продлить, закончить. Это весь урок 01 в одном файле.
//
// Главное правило: каждая запись воркера в прогон — условная. В WHERE стоят его имя (lease_owner) и номер
// попытки (attempt). Если прогон уже забрал другой воркер, условие не совпадёт, запрос изменит 0 строк — и
// опоздавший узнает об этом из rowCount, ничего не испортив. Это «ограждающий номер» (fencing token).
import type pg from 'pg'
import { addEvent } from './runs.ts'
import type { Failure } from '../../shared/types.ts'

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
    if (r.rowCount === 1) {
      await dropReservations(c, lease.runId) // шаг, который не дошёл до расчёта, не должен оставить бронь в «потрачено»
      await addEvent(c, lease.runId, outcome.status === 'succeeded' ? 'run.succeeded' : 'run.failed', { owner: lease.owner, attempt: lease.attempt, ...(outcome.error ? { error: outcome.error } : {}) })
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

/** Статусы, на которых шаг закончен и бронь под него пересчитывается по факту. */
export const SETTLED = new Set(['succeeded', 'failed', 'cancelled', 'unknown', 'skipped'])

/** Вернуть в бюджет брони шагов, которые так и не дошли до расчёта (прогон закончился или упал раньше). В транзакции вызывающего. */
async function dropReservations(c: pg.PoolClient, runId: string) {
  await c.query(
    `UPDATE runs SET spent_credits = spent_credits - COALESCE((SELECT sum(reserved_credits) FROM steps WHERE run_id = $1), 0) WHERE id = $1`, [runId])
  await c.query('UPDATE steps SET reserved_credits = 0 WHERE run_id = $1 AND reserved_credits > 0', [runId])
}

/**
 * Бронь перед шагом (урок 05, п. 5): списание вперёд одним UPDATE с условием. Проверка «хватает ли бюджета» и
 * запись — одно действие, поэтому двое не потратят один и тот же остаток: второй UPDATE ждёт первого и
 * перепроверяет условие уже на новой строке. Ответ — число изменённых строк: 1 — бронь есть, 0 — отказ.
 *
 * Сумма брони пишется в строку шага: воркер умер — следующий видит, что бронь уже взята, и второй раз не берёт.
 * `lost` — аренда не наша; `over` — бюджета не хватает.
 */
export async function reserve(pool: pg.Pool, lease: Lease, seq: number, credits: number): Promise<'ok' | 'over' | 'lost'> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const had = await c.query<{ reserved_credits: number }>('SELECT reserved_credits FROM steps WHERE run_id = $1 AND seq = $2', [lease.runId, seq])
    if ((had.rows[0]?.reserved_credits ?? 0) > 0) { await c.query('COMMIT'); return 'ok' } // бронь осталась от прошлой попытки
    const r = await c.query(
      `UPDATE runs SET spent_credits = spent_credits + $4, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3
         AND spent_credits + $4 <= budget_credits`, // ← вот строка, которая не даёт потратить остаток дважды
      [lease.runId, lease.owner, lease.attempt, credits],
    )
    if (r.rowCount === 1) {
      await c.query('UPDATE steps SET reserved_credits = $3, updated_at = now() WHERE run_id = $1 AND seq = $2', [lease.runId, seq, credits])
      await c.query('COMMIT')
      return 'ok'
    }
    // Ноль строк — не ошибка, а ответ. Причин две, и их надо различить: аренда ушла или бюджета не хватает.
    const mine = await c.query('SELECT 1 FROM runs WHERE id = $1 AND lease_owner = $2 AND attempt = $3', [lease.runId, lease.owner, lease.attempt])
    await c.query('COMMIT')
    return mine.rowCount ? 'over' : 'lost'
  } catch (e) {
    await c.query('ROLLBACK')
    throw e
  } finally {
    c.release()
  }
}

/** Прогону нужно согласие человека: воркер поставил его в `waiting_approval` и отпустил. Не провал и не «нет связи». */
export class NeedsApproval extends Error {}

/** Вопрос человеку: сколько всего нужно секунд карты, на какой запуск (отпечаток) и почему спрашиваем. */
export interface ApprovalAsk { credits: number; paramsHash: string; reason: string }

/**
 * Поставить прогон ждать согласия: `running → waiting_approval`, аренда снимается, вопрос пишется событием —
 * одной транзакцией и под ограждающим номером. false — аренда уже не наша.
 */
export async function parkForApproval(pool: pg.Pool, lease: Lease, ask: ApprovalAsk): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    const r = await c.query<{ budget_credits: number; spent_credits: number }>(
      `UPDATE runs SET status = 'waiting_approval', lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status = 'running' RETURNING budget_credits, spent_credits`,
      [lease.runId, lease.owner, lease.attempt],
    )
    if (r.rowCount === 1) {
      await addEvent(c, lease.runId, 'run.waiting_approval', { ...ask, budget: r.rows[0]!.budget_credits, spent: r.rows[0]!.spent_credits, owner: lease.owner, attempt: lease.attempt })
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
 * Потратить согласие (урок 05, п. 4). Вызывается перед началом работы. Если прогон спрашивал человека
 * (`run.waiting_approval`) и с тех пор согласие не тратилось — нужно согласие, которое:
 *   дано после вопроса; на этот же отпечаток (пайплайн, граф, параметры, файлы — как они есть СЕЙЧАС);
 *   не просрочено (по часам базы); покрывает цену, как она считается СЕЙЧАС.
 * Подошло — помечается использованным в той же транзакции: второй раз по нему не начать.
 * Возвращает null (можно работать), причину отказа или 'lost' (аренда не наша).
 */
export async function useApproval(pool: pg.Pool, lease: Lease, hashNow: string, needNow: number): Promise<null | 'lost' | { reason: string }> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    // Замок строки прогона: два воркера на одно согласие идут по очереди (и ограждение — аренда наша).
    const mine = await c.query('SELECT 1 FROM runs WHERE id = $1 AND lease_owner = $2 AND attempt = $3 FOR UPDATE', [lease.runId, lease.owner, lease.attempt])
    if (!mine.rowCount) { await c.query('COMMIT'); return 'lost' }
    const last = async (type: string) => (await c.query<{ id: string }>('SELECT id FROM events WHERE run_id = $1 AND type = $2 ORDER BY id DESC LIMIT 1', [lease.runId, type])).rows[0]?.id
    const asked = await last('run.waiting_approval')
    const used = await last('approval.used')
    if (!asked || (used && BigInt(used) > BigInt(asked))) { await c.query('COMMIT'); return null } // человека не спрашивали или ответ уже потрачен
    const g = (await c.query<{ id: string; hash: string; max: number; fresh: boolean }>(
      `SELECT id, payload->>'hash' AS hash, (payload->>'maxCredits')::int AS max, now() < (payload->>'expiresAt')::timestamptz AS fresh
       FROM events WHERE run_id = $1 AND type = 'approval.granted' AND id > $2 ORDER BY id DESC LIMIT 1`, [lease.runId, asked])).rows[0]
    const reason = !g ? 'согласия на этот запуск нет'
      : g.hash !== hashNow ? 'запуск изменился после согласия: граф, параметры или файлы уже другие'
      : !g.fresh ? 'согласие просрочено'
      : needNow > g.max ? `цена выросла: согласие было до ${g.max} с карты, сейчас нужно ${needNow}`
      : null
    if (!reason) await addEvent(c, lease.runId, 'approval.used', { approval: Number(g!.id), owner: lease.owner, attempt: lease.attempt })
    await c.query('COMMIT')
    return reason ? { reason } : null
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
  set: { status: string; providerJobId?: string | null; submissions?: number; result?: unknown; error?: string | null; failure?: Failure | null },
  event: { type: Parameters<typeof addEvent>[2]; payload?: Record<string, unknown> } | null, // null — запись без события (намерение отправить)
  spentSeconds = 0,
): Promise<boolean> {
  const c = await pool.connect()
  try {
    await c.query('BEGIN')
    // Расчёт по факту (урок 05, п. 5): шаг закончился — бронь под него снимается, вместо неё встаёт то, что карта
    // отработала на самом деле. Это пересчёт, а не прибавление: иначе секунды шага посчитались бы дважды.
    const settle = SETTLED.has(set.status)
    const r = await c.query(
      `UPDATE runs SET spent_credits = spent_credits + $4
           - CASE WHEN $5 THEN COALESCE((SELECT reserved_credits FROM steps WHERE run_id = $1 AND seq = $6), 0) ELSE 0 END,
         updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3`,
      [lease.runId, lease.owner, lease.attempt, Math.ceil(spentSeconds), settle, seq], // 1 кредит = 1 секунда карты, вверх
    )
    if (r.rowCount === 1) {
      await c.query(
        `UPDATE steps SET status = $3,
           provider_job_id = COALESCE($4, provider_job_id),
           result = COALESCE($5, result),
           error = $6,
           submissions = COALESCE($7, submissions),
           reserved_credits = CASE WHEN $8 THEN 0 ELSE reserved_credits END,
           failure = $9,
           updated_at = now()
         WHERE run_id = $1 AND seq = $2`,
        // Вид сбоя пишется вместе со статусом: у failed и unknown он есть, у остальных стирается (ограничение базы, миграция 006).
        [lease.runId, seq, set.status, set.providerJobId ?? null, set.result === undefined ? null : JSON.stringify(set.result), set.error ?? null, set.submissions ?? null, settle, set.failure ?? null],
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
 * Записать упавшую попытку, за которой будет следующая (шаг 13з): списать секунды, которые карта на неё отработала, и
 * записать событие `step.retrying` — одной транзакцией, под ограждающим номером. Умрёт воркер до записи — следующий
 * увидит ту же упавшую задачу и решит заново; после — прочтёт запись и пойдёт на следующую попытку. Попытка не
 * потеряется и не спишется дважды.
 *
 * Потолок секунд карты на прогон — бюджет шага 5. Повтор пишется, только если с этой попыткой всё списанное и
 * забронированное остаётся в бюджете: бронь шага не снимается, она достаётся следующей попытке. Не влезает — не пишется
 * ничего, ответ `{ spent, budget }`: шаг запишут `failed` с причиной, и попытку спишет уже та запись.
 *
 * `fresh` — задача у ComfyUI кончилась (ошибкой или прерыванием): номер задачи стирается и шаг снова `pending`, следующая
 * попытка — новая отправка. Без `fresh` номер остаётся: следующая попытка сначала спросит ComfyUI (шаг 2).
 */
export async function retryStep(
  pool: pg.Pool, lease: Lease, seq: number, fresh: boolean, record: Record<string, unknown>, spentSeconds: number,
): Promise<'ok' | 'lost' | { spent: number; budget: number }> {
  const c = await pool.connect()
  const spent = Math.ceil(spentSeconds) // 1 кредит = 1 секунда карты, вверх — как у любой записи шага
  try {
    await c.query('BEGIN')
    const r = await c.query(
      `UPDATE runs SET spent_credits = spent_credits + $4, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3
         AND spent_credits + $4 <= budget_credits`, // ← потолок: попытка, за которой карте не на что считать следующую, — последняя
      [lease.runId, lease.owner, lease.attempt, spent],
    )
    if (r.rowCount === 1) {
      await c.query(
        `UPDATE steps SET status = CASE WHEN $3 THEN 'pending' ELSE status END,
           provider_job_id = CASE WHEN $3 THEN NULL ELSE provider_job_id END,
           updated_at = now()
         WHERE run_id = $1 AND seq = $2`,
        [lease.runId, seq, fresh],
      )
      await addEvent(c, lease.runId, 'step.retrying', { seq, ...record })
      await c.query('COMMIT')
      return 'ok'
    }
    // Ноль строк, как у брони: аренда ушла или не влезает в бюджет. Различаем — и для причины берём числа.
    const mine = await c.query<{ spent_credits: number; budget_credits: number }>(
      'SELECT spent_credits, budget_credits FROM runs WHERE id = $1 AND lease_owner = $2 AND attempt = $3', [lease.runId, lease.owner, lease.attempt])
    await c.query('COMMIT')
    const row = mine.rows[0]
    return row ? { spent: row.spent_credits + spent, budget: row.budget_credits } : 'lost'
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
export async function journalPlan(pool: pg.Pool, lease: Lease, result: { files: unknown[] } & Record<string, unknown>): Promise<{ kind: string; result: unknown } | null> {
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
    const r = await c.query(
      `UPDATE runs SET status = 'cancelled', lease_owner = NULL, lease_until = NULL, updated_at = now()
       WHERE id = $1 AND lease_owner = $2 AND attempt = $3 AND status = 'cancelling'`,
      [lease.runId, lease.owner, lease.attempt],
    )
    if (r.rowCount === 1) {
      await dropReservations(c, lease.runId)
      const spent = await c.query<{ spent_credits: number }>('SELECT spent_credits FROM runs WHERE id = $1', [lease.runId])
      const skipped = await c.query(
        `UPDATE steps SET status = 'cancelled', error = 'прогон остановлен до этого шага', updated_at = now()
         WHERE run_id = $1 AND seq > 0 AND status = 'pending'`, [lease.runId])
      await addEvent(c, lease.runId, 'run.cancelled', { owner: lease.owner, attempt: lease.attempt, spentCredits: spent.rows[0]!.spent_credits, notStarted: skipped.rowCount ?? 0 })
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
