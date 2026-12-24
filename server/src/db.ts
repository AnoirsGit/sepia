// База: пул соединений pg, разовое применение схемы и проверка «жива ли».
import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

const schemaPath = new URL('../../db/schema.sql', import.meta.url)
const migrationsDir = new URL('../../db/migrations/', import.meta.url)

/** Имя соединений воркера в базе: по нему сервер видит, жив ли хоть один (шаг 9д). */
export const WORKER_APP = 'sepia-worker'

export function createPool(url: string, name?: string): pg.Pool {
  // Короткий таймаут: недоступная база должна давать быстрый отказ, а не зависание /health.
  return new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 2000, ...(name ? { application_name: name, idleTimeoutMillis: 0 } : {}) })
}

/**
 * Применяет db/schema.sql один раз (если таблицы runs нет), потом ВСЕ файлы db/migrations/*.sql по порядку имён —
 * при каждом старте. Миграции написаны повторяемыми (ADD COLUMN IF NOT EXISTS), поэтому живая база, созданная
 * до них, догоняет, а свежая не ломается. Возвращает true, если применялась базовая схема.
 */
export async function migrate(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query("SELECT to_regclass('public.runs') AS t")
  const fresh = !rows[0].t
  if (fresh) await pool.query(await readFile(schemaPath, 'utf8'))
  const files = (await readdir(migrationsDir)).filter((f) => f.endsWith('.sql')).sort()
  for (const f of files) await pool.query(await readFile(new URL(f, migrationsDir), 'utf8'))
  return fresh
}

/** Схема на месте: база отвечает и таблица runs есть. На этом стоит готовность (`/ready`). */
export async function schemaReady(pool: pg.Pool): Promise<boolean> {
  try {
    const { rows } = await pool.query("SELECT to_regclass('public.runs') AS t")
    return Boolean(rows[0].t)
  } catch {
    return false
  }
}

/**
 * Применяет схему, пока не получится. Сервер часто стартует раньше базы (compose, Kubernetes):
 * одна попытка при старте оставила бы его без схемы навсегда, а пробы при этом были бы зелёными.
 * Пауза растёт от 1 до 30 секунд. `sleep` и `log` — швы для тестов.
 */
export async function migrateUntilReady(
  pool: pg.Pool,
  opts: { sleep?: (ms: number) => Promise<void>; log?: (m: string) => void; tries?: number } = {},
): Promise<boolean> {
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const log = opts.log ?? ((m: string) => console.warn(m))
  let pause = 1000
  for (let i = 1; opts.tries === undefined || i <= opts.tries; i++) {
    try {
      const applied = await migrate(pool)
      log(applied ? 'схема базы применена' : 'схема базы уже на месте')
      return true
    } catch (e) {
      log(`база недоступна (попытка ${i}), повтор через ${pause / 1000} с: ${e instanceof Error ? e.message : e}`)
      await sleep(pause)
      pause = Math.min(pause * 2, 30_000)
    }
  }
  return false
}

/**
 * На связи ли хоть один воркер (шаг 9д): есть ли в этой базе соединение с его именем. Отдельного пульса нет нарочно —
 * убитый `kill -9` воркер теряет соединение в тот же миг, а пульс в таблице ещё жил бы до своего срока.
 */
export async function workerOnline(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query('SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND application_name = $1 LIMIT 1', [WORKER_APP])
  return rows.length > 0
}

export async function ping(pool: pg.Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}
