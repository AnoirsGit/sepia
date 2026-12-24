// sepia-gate, голова: решает, что делать с ComfyUI. Всё здесь — чистая логика без часов, сети и systemd:
// `decide` получает снимок мира и память и отвечает «какое состояние и какие действия», `tick` собирает снимок через
// швы (store, comfy, unit) и исполняет действия. Настоящие швы — gate-io.ts, подделки — в тестах.
//
// Три правила, на которых всё держится:
//  1. Гасить и выгружать можно только ComfyUI, которого запустила наша служба (`owned`). Запущенный руками —
//     `external`: пользуемся, но не /free и не stop (контракт, правило 8).
//  2. Работа есть — карта поднимается; работы нет — лестница: /free через freeAfter, стоп через stopAfter.
//  3. Нет связи или не запустилось — это состояние (`failed` с причиной), а не падение процесса.
import type { ComfyJob, ExecutorState } from '../../shared/types.ts'
import type { GateConfig } from './config.ts'
import { clockOf, type Control, type Publish } from './executor.ts'

export type GateTimes = Pick<GateConfig, 'freeAfterMs' | 'stopAfterMs' | 'recentMs' | 'startTimeoutMs' | 'retryMs'>

export interface UnitInfo {
  installed: boolean
  active: 'active' | 'activating' | 'deactivating' | 'inactive' | 'failed'
  mainPid: number | null
  detail: string // Result службы, если упала: exit-code, start-limit-hit …
}

export interface RawJob {
  id: string
  status: 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled'
  createdMs: number | null
  endedMs: number | null
}

export interface ComfyView {
  up: boolean
  vramUsedMb: number | null
  vramTotalMb: number | null
  running: RawJob[]
  pending: RawJob[]
  lastFinishedMs: number | null // когда закончилась последняя задача из истории, чья бы она ни была
  listenerPid: number | null // кто слушает порт ComfyUI (спрашиваем всегда, даже когда HTTP молчит: он может ещё грузить ноды)
  starterPids?: number[] // процессы `main.py` из папки ComfyUI, ещё не занявшие порт (чужой запуск, который поднимается)
  foreignBusy: boolean // идёт или ждёт хоть одна чужая задача
}

/**
 * Спрос на карту. `demand` — все прогоны, что ждут или идут; `busy` — из них с живой арендой; `inflight` — прогоны с
 * шагом в ComfyUI (submitting/submitted): история ComfyUI ещё не собрана.
 * `command` (шаг 9в) — сколько из `demand` прогонов-команд: ComfyUI им не нужен, им нужна свободная память карты.
 * `head` — команда первая в очереди: её ведут сейчас или возьмут следующей.
 */
export interface Load { demand: number; busy: number; inflight?: number; command?: { demand: number; head: boolean } }

export interface Inputs {
  now: number
  control: Control
  load: Load
  unit: UnitInfo
  comfy: ComfyView
}

export type Action = 'start' | 'stop' | 'free' | 'clear-up' | 'clear-hold' | 'reset-failed'

export interface Memory {
  state: ExecutorState | null
  since: number
  lastActive: number // последний момент, когда карта была нужна: работа в очереди или задача закончилась
  freed: boolean // модели в этом простое уже выгружены
  startedAt: number | null // когда попросили службу стартовать
  startPending: boolean // вызов `systemctl start` ещё не вернулся
  startError: string | null
  failedAt: number | null
  stopIssuedAt: number | null
  lastResetAt: number | null // когда последний раз сбрасывали «failed» (start-limit): не чаще раза в RESET_MIN_MS
  cmdFreedAt: number | null // когда выгрузили свой ComfyUI ради команды (шаг 9в): снова — только если он с тех пор считал
}

export const newMemory = (now: number): Memory => ({
  state: null, since: now,
  lastActive: now, // gate только что встал: считаем, что карта была нужна сейчас, — не гасим с порога чужое ожидание
  freed: false, startedAt: null, startPending: false, startError: null, failedAt: null, stopIssuedAt: null, lastResetAt: null,
  cmdFreedAt: null,
})

export interface Decision { state: ExecutorState; reason: string; owned: boolean; actions: Action[]; next: Memory }

/** reset-failed снимает StartLimitBurst: делаем это только по явному «Запустить» после неудачи и не чаще раза в десять минут. */
export const RESET_MIN_MS = 10 * 60_000
/** Повтор по «Запустить» после неудачи — не раньше этого срока, чтобы кнопка не крутила службу каждый оборот. */
export const KICK_BACKOFF_MS = 30_000

export const MISSING_UNIT = 'некому запустить ComfyUI: служба sepia-comfy не установлена (ops/install.sh)'

export function decide(i: Inputs, m: Memory, t: GateTimes): Decision {
  const { now, comfy: c, unit: u, control } = i
  const next: Memory = { ...m }
  const actions: Action[] = []

  // Пауза живёт, пока hold_until в будущем, — и при desired «up»: «Запустить» от любого клиента сети её не снимает,
  // снимает только POST /executor/hold {until:null}.
  const holdMs = control.desired === 'hold' || control.desired === 'up' ? control.holdUntilMs : null
  const held = holdMs != null && holdMs > now
  const up = control.desired === 'up' && !held
  if (control.desired === 'hold' && !held) actions.push('clear-hold') // «Играю до …» истекло само
  const pause = held ? `пауза до ${clockOf(holdMs!)}` : ''

  // Наш ли ComfyUI: порт слушает ровно тот процесс, который systemd считает главным у нашей службы.
  const owned = c.up && u.mainPid != null && c.listenerPid === u.mainPid
  const inQueue = c.running.length + c.pending.length
  // Спрос делится по исполнителю (шаг 9в): работа для ComfyUI — только прогоны-графы. Прогон-команда ComfyUI не будит
  // и простой не останавливает; ей нужно обратное — чтобы свой ComfyUI отдал память.
  const cmd = i.load.command ?? { demand: 0, head: false }
  const comfyDemand = Math.max(0, i.load.demand - cmd.demand)
  const busyNow = comfyDemand > 0 || inQueue > 0

  // Активность: работа в очереди sepia, непустая очередь ComfyUI, свежая закончившаяся задача (любая — наша или чужая).
  if (busyNow) next.lastActive = now
  if (c.lastFinishedMs != null && c.lastFinishedMs > next.lastActive) next.lastActive = c.lastFinishedMs
  if (next.lastActive > m.lastActive) next.freed = false // новая работа — новый простой, выгружать снова можно

  let state: ExecutorState
  let reason: string

  if (c.up) {
    next.startedAt = null; next.startError = null; next.failedAt = null
    if (up) { actions.push('clear-up'); next.lastActive = now; next.freed = false } // разовый «Запустить» исполнен
    if (!owned) {
      if (held) { state = 'held'; reason = `${pause} · ComfyUI запущен не нами, его не трогаю` }
      else { state = 'external'; reason = c.foreignBusy ? 'занят не нами' : 'запущен не нами · пользуюсь, не трогаю' }
    } else if (held) {
      state = 'held'
      if (i.load.busy === 0 && (i.load.inflight ?? 0) === 0 && inQueue === 0) { actions.push('stop'); reason = `${pause} · гашу ComfyUI` }
      else reason = `${pause} · доделываю шаг`
    } else {
      state = 'ready'; reason = 'работает'
      // Следующей идёт команда, а свой ComfyUI без работы держит модели прошлой картинки: выгружаем сразу, не ждём простоя.
      // Один раз: после /free моделей нет, пока ComfyUI снова что-то не посчитает (задача закончилась позже выгрузки).
      const loaded = m.cmdFreedAt == null || (c.lastFinishedMs != null && c.lastFinishedMs > m.cmdFreedAt)
      if (cmd.head && loaded && inQueue === 0 && (i.load.inflight ?? 0) === 0) {
        actions.push('free'); next.freed = true; next.cmdFreedAt = now; reason = 'выгружаю модели: следующей идёт команда'
      }
      if (!busyNow && (i.load.inflight ?? 0) === 0) {
        const idle = now - next.lastActive
        const recent = c.lastFinishedMs != null && now - c.lastFinishedMs < t.recentMs
        if (idle >= t.stopAfterMs && !recent) { actions.push('stop'); reason = 'простой — гашу ComfyUI' }
        else if (idle >= t.freeAfterMs && !next.freed) { actions.push('free'); next.freed = true }
      }
    }
  } else {
    next.freed = false
    const wanted = comfyDemand > 0 || up // одна команда в очереди ComfyUI не будит: он отнял бы у неё память
    const foreign = (c.listenerPid != null && c.listenerPid !== u.mainPid) || (c.starterPids ?? []).some((p) => p !== u.mainPid)
    const alive = u.active === 'activating' || u.active === 'active' || m.startPending // вызов start ещё не вернулся — службу уже просили
    if (!u.installed) {
      state = 'failed'; reason = MISSING_UNIT
    } else if (held) {
      state = 'held'; reason = pause
      // Нажали «Играю», пока ComfyUI поднимался: он наш (служба наша) — гасим.
      if (u.active === 'activating' || u.active === 'active') actions.push('stop')
    } else if (foreign) {
      // Порт держит (или вот-вот займёт) ComfyUI, запущенный не нами: второго Python на карту не ставим (контракт, правило 8).
      state = 'external'
      reason = 'ComfyUI запущен не нами и ещё не отвечает'
      next.startedAt = null
    } else if (alive) {
      const since = (next.startedAt ??= now)
      if (now - since > t.startTimeoutMs) {
        next.failedAt ??= now
        state = 'failed'; reason = `ComfyUI не ответил за ${Math.round(t.startTimeoutMs / 1000)} с после запуска`
      } else { state = 'starting'; reason = 'запускается…' }
    } else if (u.active === 'deactivating') {
      state = 'sleeping'; reason = 'гашу ComfyUI…'
    } else if (u.active === 'failed' || m.startError != null) {
      const failedAt = (next.failedAt ??= now)
      const why = m.startError ?? (u.detail || 'служба упала')
      const kicked = up && control.desiredAtMs != null && control.desiredAtMs > failedAt
      // «Запустить» ускоряет повтор, но не отменяет паузу после неудачи: не раньше KICK_BACKOFF_MS.
      const due = kicked ? now - failedAt >= KICK_BACKOFF_MS : now - failedAt >= t.retryMs
      if (wanted && due) {
        if (kicked && u.active === 'failed' && (m.lastResetAt == null || now - m.lastResetAt >= RESET_MIN_MS)) {
          actions.push('reset-failed'); next.lastResetAt = now
        }
        actions.push('start'); next.startedAt = now; next.startError = null; next.failedAt = null
        state = 'starting'; reason = 'запускается… (повтор)'
      } else { state = 'failed'; reason = `ComfyUI не запускается: ${why}` }
    } else if (wanted) {
      actions.push('start'); next.startedAt = now
      state = 'starting'; reason = 'запускается…'
    } else {
      state = 'sleeping'; reason = 'подниму, когда будет работа'
    }
  }

  if (state !== m.state) next.since = now
  next.state = state
  return { state, reason, owned, actions, next }
}

/** Пометить задачи очереди: наш шаг (номер есть в steps) или чужая. */
export function tagJobs(running: RawJob[], pending: RawJob[], ours: Map<string, { runId: string; seq: number }>): ComfyJob[] {
  const tag = (j: RawJob, status: 'running' | 'pending'): ComfyJob => {
    const mine = ours.get(j.id)
    return {
      id: j.id, status, source: mine ? 'sepia' : 'чужая',
      createdAt: j.createdMs != null ? new Date(j.createdMs).toISOString() : null,
      ...(mine ? { runId: mine.runId, seq: mine.seq } : {}),
    }
  }
  // Ждущие — по времени постановки: так ComfyUI их и выполнит.
  const waiting = [...pending].sort((a, b) => (a.createdMs ?? 0) - (b.createdMs ?? 0))
  return [...running.map((j) => tag(j, 'running')), ...waiting.map((j) => tag(j, 'pending'))]
}

export interface GateIO {
  now(): number
  log(m: string): void
  store: {
    control(): Promise<Control>
    load(): Promise<Load>
    ourJobs(ids: string[]): Promise<Map<string, { runId: string; seq: number }>>
    publish(p: Publish): Promise<void>
    clearUp(): Promise<void>
    clearHold(): Promise<void>
  }
  /** Чтение ComfyUI и единственная запись — /free. Вызывается только для своего ComfyUI. */
  comfy: { probe(): Promise<Omit<ComfyView, 'foreignBusy'>>; free(): Promise<void> }
  /** Память всей карты (nvidia-smi, шаг 9в); null — неизвестна. Нет шва — память, как раньше, только от ComfyUI. */
  gpu?: { memory(): Promise<{ usedMb: number; totalMb: number } | null> }
  unit: {
    show(): Promise<UnitInfo>
    start(): Promise<void> // возвращается, когда ComfyUI ответил (ExecStartPost), или отказом с причиной
    stop(): Promise<void>
    resetFailed(): Promise<void>
  }
}

const STOP_REPEAT_MS = 90_000 // повторно просить службу остановиться раньше не имеет смысла: она гаснет до минуты

/** Один оборот: собрать снимок, решить, исполнить, записать. Ошибки швов не роняют gate, а становятся состоянием. */
export async function tick(io: GateIO, mem: Memory, t: GateTimes): Promise<Decision> {
  const now = io.now()
  const [control, load, unit, comfy, gpu] = await Promise.all([
    io.store.control(),
    io.store.load(),
    io.unit.show().catch((e): UnitInfo => ({ installed: false, active: 'inactive', mainPid: null, detail: `systemctl: ${e instanceof Error ? e.message : e}` })),
    io.comfy.probe().catch((): Omit<ComfyView, 'foreignBusy'> => ({ up: false, vramUsedMb: null, vramTotalMb: null, running: [], pending: [], lastFinishedMs: null, listenerPid: null, starterPids: [] })),
    io.gpu?.memory().catch(() => null) ?? null,
  ])
  const ours = await io.store.ourJobs([...comfy.running, ...comfy.pending].map((j) => j.id)).catch(() => new Map<string, { runId: string; seq: number }>())
  const queue = tagJobs(comfy.running, comfy.pending, ours)
  const view: ComfyView = { ...comfy, foreignBusy: queue.some((j) => j.source === 'чужая') }

  const d = decide({ now, control, load, unit, comfy: view }, mem, t)
  Object.assign(mem, d.next)

  for (const a of d.actions) {
    // Последний замок на правило 1: даже если решение ошиблось, чужой ComfyUI не получит ни /free, ни stop.
    if (a === 'free' && !d.owned) continue
    if (a === 'stop' && comfy.up && !d.owned) continue
    try {
      if (a === 'free') {
        // Ради команды выгружаем не от простоя: в журнале — зачем, иначе «простой» при полной очереди сбивает с толку.
        io.log(d.next.cmdFreedAt === now ? 'выгружаю модели (/free): следующей идёт команда' : 'простой: выгружаю модели (/free)')
        await io.comfy.free()
      }
      else if (a === 'stop') {
        if (mem.stopIssuedAt != null && now - mem.stopIssuedAt < STOP_REPEAT_MS) continue
        mem.stopIssuedAt = now
        io.log('гашу службу ComfyUI')
        void io.unit.stop().catch((e) => io.log(`не смог погасить: ${e instanceof Error ? e.message : e}`))
      } else if (a === 'start') {
        if (mem.startPending) continue
        mem.startPending = true
        io.log('запускаю службу ComfyUI')
        void (async () => {
          try { await io.unit.start() }
          catch (e) { mem.startError = e instanceof Error ? e.message : String(e); mem.startedAt = null; mem.failedAt = io.now() }
          finally { mem.startPending = false }
        })()
      } else if (a === 'reset-failed') { io.log('сбрасываю «failed» службы по «Запустить»'); await io.unit.resetFailed().catch(() => {}) }
      else if (a === 'clear-up') await io.store.clearUp()
      else if (a === 'clear-hold') await io.store.clearHold()
    } catch (e) {
      io.log(`действие ${a} не удалось: ${e instanceof Error ? e.message : e}`)
    }
  }

  // Память — по драйверу (вся карта, и когда ComfyUI спит); nvidia-smi молчит — что сказал ComfyUI, как до шага 9в.
  // По ней воркер решает, хватит ли памяти прогону-команде (executor.ts, memoryWait).
  // Время снимка — начало оборота, до замера: /free может задержать запись на секунды, а снимок к тому времени устарел.
  await io.store.publish({
    state: d.state, reason: d.reason, since: mem.since, owned: d.owned,
    vramUsedMb: gpu?.usedMb ?? comfy.vramUsedMb, vramTotalMb: gpu?.totalMb ?? comfy.vramTotalMb, queue, at: now,
  })
  return d
}

// ——— живой поток ComfyUI ———

export type LiveMsg =
  | { t: 'progress'; id: string; v: number; m: number; n?: string }
  | { t: 'start'; id: string }
  | { t: 'done'; id: string; ok: boolean }

/** Сообщение websocket ComfyUI → короткое событие. Всё лишнее (картинки-превью, статус, ноды) — null. */
export function parseLive(raw: unknown): LiveMsg | null {
  if (typeof raw !== 'string') return null // двоичные кадры — превью, их не берём
  let j: { type?: string; data?: any }
  try { j = JSON.parse(raw) } catch { return null }
  const d = j.data ?? {}
  const id = typeof d.prompt_id === 'string' ? d.prompt_id : null
  if (!id) return null
  switch (j.type) {
    case 'progress':
      return Number.isFinite(d.value) && Number.isFinite(d.max) && d.max > 0 ? { t: 'progress', id, v: d.value, m: d.max, ...(d.node != null ? { n: String(d.node) } : {}) } : null
    case 'progress_state': {
      // Узел, который считается сейчас: у него state = running и известен максимум.
      const nodes = Object.values(d.nodes ?? {}) as Array<{ value?: number; max?: number; state?: string; node_id?: string }>
      const cur = nodes.find((n) => n.state === 'running' && Number(n.max) > 0)
      return cur ? { t: 'progress', id, v: Number(cur.value), m: Number(cur.max), ...(cur.node_id != null ? { n: String(cur.node_id) } : {}) } : null
    }
    case 'execution_start': return { t: 'start', id }
    case 'executing': return d.node === null ? { t: 'done', id, ok: true } : null // node: null — граф дошёл до конца
    case 'execution_error':
    case 'execution_interrupted': return { t: 'done', id, ok: false }
    default: return null
  }
}
