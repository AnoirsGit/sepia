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

export async function ping(pool: pg.Pool): Promise<boolean> {
  try {
    await pool.query('SELECT 1')
    return true
  } catch {
    return false
  }
}
