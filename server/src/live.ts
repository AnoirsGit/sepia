// Живой прогресс карты на стороне сервера: gate шлёт `pg_notify('sepia_progress', …)`, сервер слушает и раздаёт
// по SSE (`GET /comfy/live`). Сервер к ComfyUI не ходит — всё, что он знает о нём, пришло через базу.
import { EventEmitter } from 'node:events'
import pg from 'pg'
import type { LiveMsg } from './gate.ts'

const FRESH_MS = 60_000 // процент старше минуты не показываем: задача, скорее всего, давно кончилась

export class LiveHub extends EventEmitter {
  private readonly progress = new Map<string, { value: number; max: number; at: number }>()
  push(m: LiveMsg, now = Date.now()): void {
    if (m.t === 'progress') this.progress.set(m.id, { value: m.v, max: m.m, at: now })
    else if (m.t === 'done') this.progress.delete(m.id)
    else if (m.t === 'start') this.progress.delete(m.id)
    this.emit('msg', m)
  }
  /** Проценты задачи, если свежие. */
  progressOf(id: string, now = Date.now()): { value: number; max: number; percent: number } | null {
    const p = this.progress.get(id)
    if (!p || now - p.at > FRESH_MS || p.max <= 0) return null
    return { value: p.value, max: p.max, percent: Math.max(0, Math.min(100, Math.round((p.value / p.max) * 100))) }
  }
}

/**
 * Слушает канал NOTIFY в отдельном соединении; оборвалось — переподключается с нарастающей паузой.
 * `ready` — когда LISTEN встал в первый раз. Уведомления, пришедшие, пока соединения не было, теряются:
 * кто на них полагается, обязан иметь запасной путь (опрос).
 */
export function listenChannel(url: string, channel: string, onPayload: (payload: string) => void, log: (m: string) => void = console.warn): { close: () => Promise<void>; ready: Promise<void> } {
  let closed = false
  let client: pg.Client | null = null
  let pause = 1000
  let up: () => void = () => {}
  const ready = new Promise<void>((r) => { up = r })
  const connect = async () => {
    if (closed) return
    const c = new pg.Client({ connectionString: url, connectionTimeoutMillis: 2000 })
    c.on('notification', (n) => {
      if (n.channel === channel) onPayload(n.payload ?? '')
    })
    // Обрыв даёт у клиента pg и 'error', и 'end' — переподключаемся один раз на соединение. Иначе каждый обрыв добавлял
    // лишнее соединение LISTEN, и уведомление приходило дважды (05.12: по три сессии на канал после перезапуска базы).
    let gone = false
    const retry = () => {
      if (gone || closed) return
      gone = true
      if (client === c) client = null
      setTimeout(connect, pause)
      pause = Math.min(pause * 2, 30_000)
    }
    c.on('error', retry)
    c.on('end', retry)
    try {
      await c.connect()
      await c.query(`LISTEN ${channel}`)
      client = c
      pause = 1000
      up()
    } catch (e) {
      log(`LISTEN ${channel} не поднялся: ${e instanceof Error ? e.message : e}`)
      c.removeAllListeners('end'); c.removeAllListeners('error'); c.on('error', () => {})
      c.end().catch(() => {})
      retry()
    }
  }
  void connect()
  return { ready, close: async () => { closed = true; await client?.end().catch(() => {}) } }
}

/** Проценты задач ComfyUI от gate. */
export function listenProgress(url: string, hub: LiveHub, log: (m: string) => void = console.warn): { close: () => Promise<void> } {
  return listenChannel(url, 'sepia_progress', (payload) => {
    try { hub.push(JSON.parse(payload)) } catch { /* чужой или битый payload — пропускаем */ }
  }, log)
}
