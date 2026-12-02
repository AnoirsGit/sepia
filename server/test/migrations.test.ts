// Миграции повторяемы и при повторе не берут блокировку: server, worker и gate мигрируют при каждом старте.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { testDb, SKIP_NO_DB, type TestDb } from './db-helpers.ts'

let db: TestDb | null = null
const ready = testDb().then((d) => { db = d })
after(async () => { await db?.drop() })

test('повторный прогон миграций не берёт блокировку таблицы (нет ALTER, когда колонки на месте)', async (t) => {
  await ready
  if (!db) return t.skip(SKIP_NO_DB)
  const dir = new URL('../../db/migrations/', import.meta.url)
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort()
  // «Читатель» держит ACCESS SHARE на steps и runs; ALTER (ACCESS EXCLUSIVE) встал бы за ним и упал по lock_timeout.
  const reader = await db.pool.connect()
  const writer = await db.pool.connect()
  try {
    await reader.query('BEGIN')
    await reader.query('LOCK TABLE steps, runs IN ACCESS SHARE MODE')
    await writer.query("SET lock_timeout = '500ms'")
    for (const f of files) await writer.query(await readFile(new URL(f, dir), 'utf8'))
  } finally {
    await reader.query('ROLLBACK')
    reader.release()
    writer.release()
  }
  assert.ok(files.length >= 4)
})
