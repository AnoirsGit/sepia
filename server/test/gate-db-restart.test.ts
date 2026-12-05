import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { test } from 'node:test'
import { testDb } from './db-helpers.ts'

// 05.12: PostgreSQL перезапустился (чужой процесс в контейнере вышел с кодом 2 — см. docs/notes.md), и gate упал:
// у соединения, которое держит замок «один gate на машину», не было обработчика 'error'. Проверяем итог: сессия замка
// оборвана так же, как её обрывает перезапуск базы, — процесс жив, замок снова взят, выход по SIGTERM чистый.
const waitFor = async (ok: () => boolean, ms: number, what: string) => {
  const until = Date.now() + ms
  while (!ok()) {
    if (Date.now() > until) throw new Error(`не дождались: ${what}`)
    await new Promise((r) => setTimeout(r, 50))
  }
}

test('gate переживает обрыв соединения своего замка: замок берётся снова, процесс не падает', async (t) => {
  const db = await testDb()
  if (!db) return t.skip('PostgreSQL не запущен (npm run db:up)')
  const gate = spawn(process.execPath, [new URL('../src/gate-main.ts', import.meta.url).pathname], {
    env: {
      ...process.env,
      DATABASE_URL: db.url,
      EXECUTOR_NAME: `gate-test-${process.pid}`,
      COMFY_URL: 'http://127.0.0.1:9', // никто не слушает: ComfyUI «выключен», работы в пустой базе нет — службу gate не тронет
      COMFY_UNIT: `sepia-test-absent-${process.pid}.service`,
      GATE_TICK_MS: '200',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let out = ''
  gate.stdout.on('data', (d) => (out += d))
  gate.stderr.on('data', (d) => (out += d))
  const exited = new Promise<number | null>((r) => gate.on('exit', (c) => r(c)))
  // Только замки своей временной базы: живой gate владельца держит такой же замок в базе sepia.
  const locks = `FROM pg_locks WHERE locktype = 'advisory' AND granted AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`
  try {
    await waitFor(() => out.includes('старт:'), 15_000, 'старт gate')
    const cut = await db.pool.query(`SELECT pg_terminate_backend(pid) ${locks}`)
    assert.equal(cut.rowCount, 1, 'оборвана ровно одна сессия — та, что держит замок')
    await waitFor(() => out.includes('замок снова взят') || gate.exitCode !== null, 15_000, 'замок снова взят')
    assert.equal(gate.exitCode, null, `gate жив; вывод:\n${out}`)
    const held = await db.pool.query<{ n: number }>(`SELECT count(*)::int AS n ${locks}`)
    assert.equal(held.rows[0]!.n, 1, 'замок снова держит gate')
  } finally {
    if (gate.exitCode === null) gate.kill('SIGTERM')
    const code = await exited
    await db.drop()
    assert.equal(code, 0, `выход по SIGTERM чистый; вывод:\n${out}`)
  }
})
