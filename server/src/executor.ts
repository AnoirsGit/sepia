// Исполнитель (шаг 3): строка `executors` и всё, что её читает и пишет. Здесь нет ни ComfyUI, ни systemd —
// только база, чтобы сервер, воркер и gate видели одно и то же одними и теми же словами.
//
// Правило: пишет состояние только gate; сервер пишет лишь `desired` и `hold_until` (кнопки); воркер только читает.
import type pg from 'pg'
import type { ComfyJob, Executor, ExecutorState } from '../../shared/types.ts'
import { HEAD_ID, LIVE } from './lease.ts'

export type Desired = 'up' | 'auto' | 'hold'

/** Время «14:05» по местным часам: так его видит человек и так оно попадает в причину ожидания. */
export const clockOf = (ms: number): string => new Date(ms).toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' })

/** Прогон отпущен на границе шагов: владелец играет. Воркер превращает это в `release` с этой фразой. */
export class RunPaused extends Error {}

/**
 * Прогон-команду отпускают на границе шагов: памяти карты не хватает (шаг 9в). Как `RunPaused`, это не сбой: воркер
 * превращает его в `release` с фразой «жду память карты: …». Шаг не начат, бронь не взята, готовое остаётся готовым.
 */
export class MemoryShort extends Error {}

interface Row {
  name: string
  state: ExecutorState
  reason: string
  since: Date
  comfy_owned: boolean
  vram_used_mb: number | null
  vram_total_mb: number | null
  desired: Desired
  desired_at: Date | null
  hold_until: Date | null
  heartbeat: Date | null
  queue: ComfyJob[]
  queue_at: Date | null
}

export async function readRow(pool: pg.Pool, name: string): Promise<Row | null> {
  const { rows } = await pool.query<Row>('SELECT * FROM executors WHERE name = $1', [name])
  return rows[0] ?? null
}

export interface ExecutorView extends Executor {
  gate: 'alive' | 'absent' // пульс свежий или нет: от этого зависит, верить ли строке
  queue: ComfyJob[]
  queueAt: string | null // когда gate снял снимок — очередь ComfyUI и память карты (с шага 9в — время замера, а не записи)
}

/**
 * Что видят все: строка + возраст пульса. Пульс старый или строки нет — `offline` и честная причина.
 * Пауза, которая уже истекла, не показывается: `held` в строке мог пережить своё время на один тик gate.
 */
export function viewOf(row: Row | null, name: string, now: number, staleMs: number): ExecutorView {
  const beat = row?.heartbeat?.getTime() ?? null
  const alive = beat != null && now - beat <= staleMs
  const holdMs = row?.hold_until?.getTime() ?? null
  const holdOn = row?.desired === 'hold' && holdMs != null && holdMs > now
  if (!row || !alive) {
    return {
      name, state: 'offline', since: row?.heartbeat?.toISOString() ?? null, comfyOwned: false,
      reason: !row ? 'sepia-gate ещё ни разу не запускался' : 'sepia-gate молчит: ПК не в сети или служба стоит',
      vramUsedMb: null, vramTotalMb: null, desired: row?.desired ?? 'auto', holdUntil: holdOn ? row!.hold_until!.toISOString() : null,
      heartbeatAt: row?.heartbeat?.toISOString() ?? null, gate: 'absent', queue: [], queueAt: null,
    }
  }
  let state = row.state
  let reason = row.reason
  // Строка говорит «пауза», а время вышло, и gate ещё не снял её: для читателя паузы уже нет.
  if (state === 'held' && !holdOn) { state = 'sleeping'; reason = 'пауза закончилась' }
  return {
    name, state, reason, since: row.since.toISOString(), comfyOwned: row.comfy_owned,
    vramUsedMb: row.vram_used_mb, vramTotalMb: row.vram_total_mb,
    desired: holdOn ? 'hold' : row.desired === 'hold' ? 'auto' : row.desired,
    holdUntil: holdOn ? row.hold_until!.toISOString() : null,
    heartbeatAt: row.heartbeat!.toISOString(), gate: 'alive', queue: row.queue ?? [], queueAt: row.queue_at?.toISOString() ?? null,
  }
}

export async function executorView(pool: pg.Pool, name: string, now: number, staleMs: number): Promise<ExecutorView> {
  return viewOf(await readRow(pool, name), name, now, staleMs)
}

/** Кнопка «Запустить» (up) или «снять паузу / вернуть автоматику» (auto). Строки ещё нет — создаём пустую, gate её дополнит. */
export async function setDesired(pool: pg.Pool, name: string, desired: 'up' | 'auto'): Promise<void> {
  await pool.query(
    `INSERT INTO executors (name, desired, desired_at) VALUES ($1, $2, now())
     ON CONFLICT (name) DO UPDATE SET desired = $2, desired_at = now(), hold_until = NULL`,
    [name, desired],
  )
}

/** «Играю до …»; `until` = null снимает паузу. */
export async function setHold(pool: pg.Pool, name: string, until: Date | null): Promise<void> {
  if (!until) {
    await pool.query(
      `INSERT INTO executors (name) VALUES ($1)
       ON CONFLICT (name) DO UPDATE SET hold_until = NULL, desired = CASE WHEN executors.desired = 'hold' THEN 'auto' ELSE executors.desired END`,
      [name],
    )
    return
  }
  await pool.query(
    `INSERT INTO executors (name, desired, desired_at, hold_until) VALUES ($1, 'hold', now(), $2)
     ON CONFLICT (name) DO UPDATE SET desired = 'hold', desired_at = now(), hold_until = $2`,
    [name, until],
  )
}

/**
 * Пауза «Играю до …» — одно правило для графа и для команды, до взятия и на границе шагов. Паузу пишет сам сервер
 * (`hold_until`), поэтому молчащий gate её не отменяет: `viewOf` считает её и у offline-строки. null — паузы нет
 * (или строку прочитать не удалось: база моргнула — не повод держать карту).
 */
export function holdOf(v: ExecutorView | null): string | null {
  return v?.holdUntil ? `пауза до ${clockOf(new Date(v.holdUntil).getTime())}` : null
}

/**
 * Готова ли карта принять работу — с точки зрения воркера. Сначала пауза владельца (`holdOf`), при любом gate. Дальше:
 * пока gate жив, верим строке; молчит — прежняя прямая проверка ComfyUI (`direct`), чтобы без gate ничего не ломалось.
 * Воркер ComfyUI не запускает и не гасит никогда. Причина — готовая фраза для очереди: её прочтёт человек у ждущего прогона.
 */
export async function gateReadiness(
  pool: pg.Pool, name: string, staleMs: number, direct: () => Promise<boolean>, now = Date.now(),
): Promise<{ ok: boolean; reason: string }> {
  let v: ExecutorView | null = null
  try { v = await executorView(pool, name, now, staleMs) } catch { /* база моргнула — как будто gate нет */ }
  const hold = holdOf(v)
  if (hold) return { ok: false, reason: hold }
  if (!v || v.gate === 'absent') return { ok: await direct(), reason: 'не отвечает' }
  if (v.state === 'ready' || v.state === 'external') return { ok: true, reason: '' }
  return { ok: false, reason: `жду ComfyUI: ${v.reason}` }
}

const gbOf = (mb: number): string => (mb / 1024).toLocaleString('ru', { maximumFractionDigits: 1 })

/** Gate молчит — тот же признак, что у графа (`gate: 'absent'`, в `GET /executor` — offline): старым числам не верим. */
export const MEMORY_SILENT = 'память карты неизвестна — gate молчит'
/**
 * Ожидание свежего снимка прервано (`halt`). Человек видит эту фразу, только когда воркер остановили: «Стоп» и ушедшую
 * аренду execute.ts разбирает раньше, чем доходит до неё.
 */
export const MEMORY_UNCHECKED = 'память карты не проверена — воркер остановлен'
/** Gate жив, но чисел нет: nvidia-smi не ответил, а ComfyUI спит (его `/system_stats` — запасной источник). */
export const MEMORY_BLIND = 'память карты неизвестна — nvidia-smi не ответил'

/**
 * Хватит ли памяти карты прогону-команде (шаг 9в). `needGb` — `vramGb` пайплайна; память — та, что gate записал в строку
 * (nvidia-smi, вся карта). Не хватает — фраза для человека: сколько нужно, сколько свободно и, если память держит
 * ComfyUI, запущенный руками, — что его не трогаем. Память неизвестна (gate молчит или чисел нет) — тоже фраза: прогон
 * не стартует вслепую. null — только когда памяти хватает или программе карта не нужна (`vramGb: 0`).
 * `v` = null — строку прочитать не удалось (база моргнула): как будто gate молчит.
 */
export function memoryWait(needGb: number, v: ExecutorView | null): string | null {
  if (needGb <= 0) return null
  if (!v || v.gate !== 'alive') return MEMORY_SILENT
  if (v.vramUsedMb == null || v.vramTotalMb == null) return MEMORY_BLIND
  const freeMb = Math.max(0, v.vramTotalMb - v.vramUsedMb)
  if (freeMb >= needGb * 1024) return null
  const who = v.state === 'external' ? ' · ComfyUI запущен не нами — его не трогаю' : ''
  return `жду память карты: нужно ${gbOf(needGb * 1024)} ГБ, свободно ${gbOf(freeMb)} из ${gbOf(v.vramTotalMb)} ГБ${who}`
}

/**
 * То же по базе, перед шагом прогона-команды. База моргнула — как будто gate молчит.
 *
 * `after` — когда кончился прошлый шаг этого прогона (часы этого ПК, как у gate). Снимок, снятый раньше, видел память и
 * его программы: своя память показалась бы чужой, и прогон отпустили бы зря. Если такой снимок говорит «не хватает», ему
 * не верим — ждём следующий оборот gate (раз в 3 с); не дождались за `staleMs` — gate, считай, молчит. Говорит «хватает» —
 * верим сразу: без своей программы свободно только больше, а ждать оборот перед каждой фразой — минуты на сорок фраз.
 * `halt()` спрашивается перед каждой паузой ожидания: «Стоп», ушедшая аренда или остановка воркера — ответ сразу,
 * `MEMORY_UNCHECKED`, а не через `staleMs`.
 */
export async function memoryShortage(
  pool: pg.Pool, name: string, staleMs: number, needGb: number, after: number | null = null, halt?: () => boolean, pollMs = 200,
): Promise<string | null> {
  const deadline = Date.now() + staleMs
  for (;;) {
    let v: ExecutorView | null = null
    try { v = await executorView(pool, name, Date.now(), staleMs) } catch { /* v = null: как без gate */ }
    const short = memoryWait(needGb, v)
    const before = after != null && v?.gate === 'alive' && !(Date.parse(v.queueAt ?? '') > after)
    if (!short || !before) return short
    if (halt?.()) return MEMORY_UNCHECKED
    if (Date.now() >= deadline) return MEMORY_SILENT
    await new Promise((r) => setTimeout(r, pollMs))
  }
}

/**
 * Готовность для прогона-команды (шаг 9в): ComfyUI ей не нужен — ни запущенный, ни готовый. Не берём её в паузе
 * «Играю до …» (то же правило, что у графа, — `holdOf`) и пока не известно, что памяти карты хватает (`memoryWait`).
 */
export async function commandReadiness(
  pool: pg.Pool, name: string, staleMs: number, needGb: number, now = Date.now(),
): Promise<{ ok: boolean; reason: string; event?: 'run.waiting_memory' }> {
  let v: ExecutorView | null = null
  try { v = await executorView(pool, name, now, staleMs) } catch { /* v = null: паузы не видно, память неизвестна */ }
  const hold = holdOf(v)
  if (hold) return { ok: false, reason: hold }
  const short = memoryWait(needGb, v)
  // Ожидание памяти — своё событие (`run.waiting_memory`), как в телеметрии: «жду ComfyUI» здесь было бы неправдой.
  return short ? { ok: false, reason: short, event: 'run.waiting_memory' } : { ok: true, reason: '' }
}

/** Пауза «играю» для границы между шагами: фраза, если сейчас пауза, иначе null. Правило то же, что до взятия, — `holdOf`. */
export async function gateHold(pool: pg.Pool, name: string, staleMs: number, now = Date.now()): Promise<string | null> {
  try { return holdOf(await executorView(pool, name, now, staleMs)) } catch { return null } // база моргнула — не повод бросать прогон
}

// ——— запись со стороны gate ———

export interface Control { desired: Desired; desiredAtMs: number | null; holdUntilMs: number | null }

export async function readControl(pool: pg.Pool, name: string): Promise<Control> {
  const r = await readRow(pool, name)
  return { desired: r?.desired ?? 'auto', desiredAtMs: r?.desired_at?.getTime() ?? null, holdUntilMs: r?.hold_until?.getTime() ?? null }
}

/**
 * Сколько прогонов ждёт или идёт (спрос на карту) и сколько из них держат живую аренду (идут прямо сейчас).
 * Шаг 9в: сколько из них — прогоны-команды (`commands` — их пайплайны) и команда ли голова очереди. Голову определяет
 * `HEAD_ID` из lease.ts — тот же отбор и порядок, что у `claim`: идущий прогон, а если никто не идёт — следующий для `claim`.
 * `cardless` (шаг 10) — команды, которым карта не нужна: ComfyUI ради них не будят, как и ради любой команды, но и
 * головой они не считаются — по голове gate выгружает модели ComfyUI, а такой программе их память ни к чему.
 */
export async function readLoad(pool: pg.Pool, commands: string[] = [], cardless: string[] = []): Promise<{ demand: number; busy: number; command: { demand: number; head: boolean } }> {
  const { rows } = await pool.query<{ demand: number; busy: number; cmd: number; head: boolean }>(
    `SELECT count(*)::int AS demand,
            count(*) FILTER (WHERE ${LIVE})::int AS busy,
            count(*) FILTER (WHERE input->>'pipeline' = ANY($1::text[]))::int AS cmd,
            COALESCE((SELECT h.input->>'pipeline' = ANY($1::text[]) AND NOT h.input->>'pipeline' = ANY($2::text[]) FROM runs h WHERE h.id = ${HEAD_ID}), false) AS head
     FROM runs WHERE status IN ('queued', 'running', 'cancelling')`, [commands, cardless])
  const r = rows[0]!
  return { demand: r.demand, busy: r.busy, command: { demand: r.cmd, head: r.head } }
}

/** Какие из этих номеров задач — наши шаги: номер лежит в steps.provider_job_id. */
export async function ourJobs(pool: pg.Pool, ids: string[]): Promise<Map<string, { runId: string; seq: number }>> {
  if (!ids.length) return new Map()
  const { rows } = await pool.query<{ provider_job_id: string; run_id: string; seq: number }>(
    'SELECT provider_job_id, run_id, seq FROM steps WHERE provider_job_id = ANY($1::text[])', [ids])
  return new Map(rows.map((r) => [r.provider_job_id, { runId: r.run_id, seq: r.seq }]))
}

export interface Publish {
  state: ExecutorState; reason: string; since: number; owned: boolean
  vramUsedMb: number | null; vramTotalMb: number | null; queue: ComfyJob[]
  /** Когда снят снимок (до замера), мс. Нет — время записи. Шаг 9в: по нему воркер отличает снимок до конца своего шага. */
  at?: number
}

/** Пульс и состояние. Не трогает desired / desired_at / hold_until: их пишет сервер, а не gate. */
export async function publish(pool: pg.Pool, name: string, p: Publish): Promise<void> {
  await pool.query(
    `INSERT INTO executors (name, state, reason, since, comfy_owned, vram_used_mb, vram_total_mb, heartbeat, queue, queue_at)
     VALUES ($1, $2, $3, to_timestamp($4 / 1000.0), $5, $6, $7, now(), $8::jsonb, COALESCE(to_timestamp($9 / 1000.0), now()))
     ON CONFLICT (name) DO UPDATE SET state = $2, reason = $3, since = to_timestamp($4 / 1000.0), comfy_owned = $5,
       vram_used_mb = $6, vram_total_mb = $7, heartbeat = now(), queue = $8::jsonb, queue_at = COALESCE(to_timestamp($9 / 1000.0), now())`,
    [name, p.state, p.reason, p.since, p.owned, p.vramUsedMb, p.vramTotalMb, JSON.stringify(p.queue), p.at ?? null],
  )
}

/** Разовый «Запустить» исполнен: снимаем, дальше автоматика. Только если его не успели нажать заново. */
export async function clearUp(pool: pg.Pool, name: string): Promise<void> {
  await pool.query(`UPDATE executors SET desired = 'auto' WHERE name = $1 AND desired = 'up'`, [name])
}

/** Время паузы вышло. Условие по времени — чтобы не снять новую паузу, поставленную между чтением и записью. */
export async function clearExpiredHold(pool: pg.Pool, name: string): Promise<void> {
  await pool.query(`UPDATE executors SET desired = 'auto', hold_until = NULL WHERE name = $1 AND desired = 'hold' AND (hold_until IS NULL OR hold_until <= now())`, [name])
}

/** Gate уходит: пульс обнуляем, чтобы читатели сразу увидели offline, а не ждали, пока он устареет. */
export async function publishOffline(pool: pg.Pool, name: string): Promise<void> {
  await pool.query(`UPDATE executors SET state = 'offline', reason = 'sepia-gate остановлен', heartbeat = NULL, comfy_owned = false WHERE name = $1`, [name])
}
