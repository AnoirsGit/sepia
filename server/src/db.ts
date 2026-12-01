// База: пул соединений pg, разовое применение схемы и проверка «жива ли».
import { readFile } from 'node:fs/promises'
import pg from 'pg'

const schemaPath = new URL('../../db/schema.sql', import.meta.url)

export function createPool(url: string): pg.Pool {
  // Короткий таймаут: недоступная база должна давать быстрый отказ, а не зависание /health.
  return new pg.Pool({ connectionString: url, max: 5, connectionTimeoutMillis: 2000 })
}

/** Применяет db/schema.sql один раз: если таблица runs уже есть — ничего не делает. */
export async function migrate(pool: pg.Pool): Promise<boolean> {
  const { rows } = await pool.query("SELECT to_regclass('public.runs') AS t")
  if (rows[0].t) return false
  await pool.query(await readFile(schemaPath, 'utf8'))
  return true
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

export async function ping(pool: pg.Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}
