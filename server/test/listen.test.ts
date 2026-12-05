import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listenChannel } from '../src/live.ts'
import { testDb } from './db-helpers.ts'

// 05.12: после перезапуска PostgreSQL у сервера оказалось по три соединения LISTEN на канал. Обрыв даёт у клиента pg и
// 'error', и 'end', и каждое запускало своё переподключение. Итог, а не путь: после обрыва — ровно одна сессия LISTEN,
// уведомление приходит один раз, после close() сессий нет.
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

test('LISTEN после обрыва: одна сессия, уведомление один раз, close() закрывает всё', async (t) => {
  const db = await testDb()
  if (!db) return t.skip('PostgreSQL не запущен (npm run db:up)')
  const channel = `sepia_test_${process.pid}`
  const sessions = async () => (await db.pool.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND query = $1`, [`LISTEN ${channel}`])).rows[0]!.n
  const got: string[] = []
  const l = listenChannel(db.url, channel, (p) => got.push(p), () => {})
  let left = -1
  try {
    await l.ready
    assert.equal(await sessions(), 1)
    await db.pool.query(`SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND query = $1`, [`LISTEN ${channel}`])
    // Переподключение — через секунду; ждём с запасом, чтобы успело и лишнее, если оно будет.
    for (let i = 0; i < 60 && (await sessions()) === 0; i++) await sleep(100)
    await sleep(2500)
    assert.equal(await sessions(), 1, 'после обрыва — ровно одна сессия LISTEN')
    await db.pool.query(`SELECT pg_notify($1, 'раз')`, [channel])
    await sleep(300)
    assert.deepEqual(got, ['раз'], 'уведомление пришло один раз')
    await l.close()
    await sleep(200)
    left = await sessions()
  } finally {
    await l.close()
    await db.drop()
  }
  assert.equal(left, 0, 'после close() сессий LISTEN нет')
})
