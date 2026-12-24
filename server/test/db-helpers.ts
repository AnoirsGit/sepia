// Тестам очереди нужен настоящий PostgreSQL: SKIP LOCKED и гонки не подделать.
// Каждый файл тестов получает свою временную базу и удаляет её в конце. Базы нет — тест честно пропускается.
import pg from 'pg'
import { createPool, migrate } from '../src/db.ts'

// Тесты не берут настоящий замок карты и не ждут её отдыха (шаг 9д): кому они нужны, задаёт свои файлы сам.
process.env.GPU_LOCK_FILE ??= ''
process.env.GPU_COOLDOWN_FILE ??= ''

const ADMIN_URL = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? 'postgres://sepia:sepia@127.0.0.1:55432/sepia'

export interface TestDb {
  url: string
  pool: pg.Pool
  drop: () => Promise<void>
}

/** null — PostgreSQL не отвечает (не запущен `npm run db:up`). */
export async function testDb(): Promise<TestDb | null> {
  const admin = new pg.Client({ connectionString: ADMIN_URL, connectionTimeoutMillis: 2000 })
  try {
    await admin.connect()
  } catch {
    return null
  }
  const name = `sepia_test_${process.pid}_${Date.now()}`
  await admin.query(`CREATE DATABASE ${name}`)
  await admin.end()
  const url = ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${name}$1`)
  const pool = createPool(url)
  await migrate(pool)
  return {
    url,
    pool,
    drop: async () => {
      await pool.end()
      const a = new pg.Client({ connectionString: ADMIN_URL })
      await a.connect()
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`)
      await a.end()
    },
  }
}

export const SKIP_NO_DB = 'PostgreSQL не отвечает — запусти npm run db:up'
