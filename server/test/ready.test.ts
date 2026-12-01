// Сервер стартует раньше базы: схема должна догнать, а /ready — честно отвечать 503, пока её нет.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { migrateUntilReady } from '../src/db.ts'
import { testApp } from './helpers.ts'

test('migrateUntilReady повторяет, пока база не ответит, и паузы растут', async () => {
  let calls = 0
  const pool = {
    query: async () => {
      calls++
      if (calls <= 3) throw new Error('connection refused')
      return { rows: [{ t: 'runs' }] } // схема уже на месте
    },
  }
  const pauses: number[] = []
  const ok = await migrateUntilReady(pool as never, { sleep: async (ms) => { pauses.push(ms) }, log: () => {} })
  assert.equal(ok, true)
  assert.deepEqual(pauses, [1000, 2000, 4000])
})

test('migrateUntilReady с пределом попыток сдаётся, а не висит вечно', async () => {
  const pool = { query: async () => { throw new Error('нет базы') } }
  const ok = await migrateUntilReady(pool as never, { sleep: async () => {}, log: () => {}, tries: 3 })
  assert.equal(ok, false)
})

test('/ready без базы — 503 not_ready, /health при этом жив', async () => {
  const { app } = await testApp()
  const ready = await app.inject({ url: '/ready' })
  assert.equal(ready.statusCode, 503)
  assert.equal(ready.json().error, 'not_ready')
  assert.equal((await app.inject({ url: '/api/ready' })).statusCode, 503)
  assert.equal((await app.inject({ url: '/health' })).statusCode, 200)
})
