// Поток событий прогона (шаг 4б; урок agent-execution/04, пункты 8–9).
//
// Правда о событиях — таблица `events`: строки с растущим номером. Поток — только способ их доставить:
// клиент говорит «у меня всё до номера N», сервер отдаёт `id > N` и запоминает наибольший отданный.
// Обрыв связи ничего не теряет: браузер переподключается и присылает свой N заголовком `Last-Event-ID`.
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type pg from 'pg'
import type { RunEvent } from '../../shared/types.ts'
import type { LiveMsg } from './gate.ts'
import { listenChannel, type LiveHub } from './live.ts'

/** Канал NOTIFY: «у прогона появилось событие». Полезная нагрузка — номер прогона. */
export const EVENTS_CHANNEL = 'sepia_events'

const PAGE = 500 // сколько событий читаем за раз: догоняющий после долгого обрыва не тянет всё одним ответом

/**
 * Звонок: будит потоки прогона, когда в базе закоммичено его событие. Сам событий не несёт — что появилось,
 * поток спрашивает у базы по своему курсору. Поэтому потерянный звонок ничего не теряет: есть ещё опрос.
 */
export class EventBell extends EventEmitter {
  constructor() {
    super()
    this.setMaxListeners(0) // слушатель на каждое открытое соединение — это не утечка
  }
}

/** Одно соединение LISTEN на весь сервер, сколько бы вкладок ни было открыто. */
export function listenEvents(url: string, bell: EventBell, log: (m: string) => void = console.warn) {
  return listenChannel(url, EVENTS_CHANNEL, (runId) => bell.emit('run', runId), log)
}

/**
 * С какого номера продолжать. `Last-Event-ID` главнее `afterId`: адрес с `afterId` браузер при переподключении
 * повторяет тот же, а заголовок несёт номер последнего события, которое он действительно получил.
 * null — номер не разобрать.
 */
export function eventCursor(header: string | undefined, query: string | undefined): number | null {
  const raw = header ?? query ?? '0'
  return /^\d{1,15}$/.test(raw) ? Number(raw) : null
}

export async function runExists(pool: pg.Pool, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return false
  return ((await pool.query('SELECT 1 FROM runs WHERE id = $1', [id])).rowCount ?? 0) > 0
}

export interface StreamDeps {
  pool: pg.Pool
  runId: string
  cursor: number
  req: IncomingMessage
  res: ServerResponse
  bell?: EventBell
  live?: LiveHub
  /** Опрос на случай потерянного звонка (соединение LISTEN переподключалось) — и единственный источник, если звонка нет. */
  pollMs: number
}

/** Держит соединение открытым и пишет в него события прогона: сначала всё после курсора, потом новые по мере появления. */
export function streamRunEvents(o: StreamDeps): void {
  const { res, pool, runId } = o
  res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
  res.write('retry: 2000\n\n') // через сколько браузеру переподключаться после обрыва

  let cursor = o.cursor
  let closed = false
  let busy = false
  let again = false
  const pump = async () => {
    if (busy) { again = true; return } // уже читаем: дочитаем и заглянем ещё раз
    busy = true
    try {
      do {
        again = false
        const { rows } = await pool.query<{ id: string; type: RunEvent['type']; payload: Record<string, unknown>; created_at: Date }>(
          `SELECT id, type, payload, created_at FROM events WHERE run_id = $1 AND id > $2 ORDER BY id LIMIT ${PAGE}`, [runId, cursor])
        for (const e of rows) {
          if (closed) return
          const ev: RunEvent = { id: Number(e.id), runId, type: e.type, payload: e.payload, createdAt: e.created_at.toISOString() }
          // `id:` — то, что браузер вернёт в Last-Event-ID; `event:` — имя события, на него подписывается интерфейс.
          res.write(`id: ${ev.id}\nevent: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`)
          cursor = ev.id // ← курсор двигается только на то, что отдано
        }
        if (rows.length === PAGE) again = true
      } while (again && !closed)
    } catch {
      /* база моргнула: курсор не сдвинулся, следующий звонок или опрос дочитает с того же места */
    } finally {
      busy = false
    }
  }

  // Процент готовности шага — мимо таблицы: его много, он ничего не решает и через секунду устареет. Номера у него
  // нет, поэтому Last-Event-ID он не двигает и после обрыва не повторяется.
  const seqOf = new Map<string, Promise<number | null>>() // номер задачи ComfyUI → номер шага этого прогона (null — задача не наша)
  const onLive = async (m: LiveMsg) => {
    if (m.t !== 'progress' || closed || m.m <= 0) return
    let found = seqOf.get(m.id)
    if (!found) {
      // Номер задачи пишется в шаг до отправки (шаг 2), так что к первому проценту он уже в базе.
      found = pool.query<{ seq: number }>('SELECT seq FROM steps WHERE run_id = $1 AND provider_job_id = $2', [runId, m.id])
        .then((r) => r.rows[0]?.seq ?? null, () => { seqOf.delete(m.id); return null })
      seqOf.set(m.id, found)
    }
    const seq = await found
    if (seq === null || closed) return
    const progress = Math.max(0, Math.min(100, Math.round((m.v / m.m) * 100)))
    const ev: RunEvent = { id: 0, runId, type: 'step.progress', payload: { seq, progress }, createdAt: new Date().toISOString() }
    res.write(`event: step.progress\ndata: ${JSON.stringify(ev)}\n\n`)
  }

  const onBell = (id: string) => { if (id === runId) void pump() }
  o.bell?.on('run', onBell)
  o.live?.on('msg', onLive)
  const poll = setInterval(() => void pump(), o.pollMs)
  const beat = setInterval(() => res.write(': жив\n\n'), 15_000) // прокси рвут молчащие соединения
  o.req.on('close', () => {
    closed = true
    clearInterval(poll)
    clearInterval(beat)
    o.bell?.off('run', onBell)
    o.live?.off('msg', onLive)
  })
  void pump()
}
