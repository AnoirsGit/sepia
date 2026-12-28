// Настоящие швы gate: systemd пользователя, ComfyUI по HTTP, его websocket, база. Тесты gate их не трогают —
// логика проверяется на подделках (gate.ts), а эти тонкие обёртки — вручную и в sepia-gate.service.
import { execFile } from 'node:child_process'
import { readdir, readFile, readlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import type pg from 'pg'
import type { GateConfig } from './config.ts'
import { clearExpiredHold, clearUp, ourJobs, publish, readControl, readLoad } from './executor.ts'
import { parseLive, type ComfyView, type GateIO, type LiveMsg, type RawJob, type UnitInfo } from './gate.ts'

const run = promisify(execFile)

type Exec = (cmd: string, args: string[], opts?: { timeout?: number }) => Promise<{ stdout: string; stderr: string }>

/** Служба ComfyUI в systemd пользователя. `exec` — шов: тест подставляет подделку, а не зовёт systemctl. */
export function systemdUnit(unit: string, exec: Exec = run as Exec): GateIO['unit'] {
  const ctl = (args: string[], timeout = 15_000) => exec('systemctl', ['--user', ...args], { timeout })
  const tail = (e: unknown) => {
    const x = e as { stderr?: string; message?: string }
    return (x.stderr?.trim() || x.message || String(e)).split('\n').slice(-3).join(' ').slice(0, 300)
  }
  return {
    async show(): Promise<UnitInfo> {
      const { stdout } = await ctl(['show', unit, '-p', 'LoadState', '-p', 'ActiveState', '-p', 'MainPID', '-p', 'Result'])
      const kv = Object.fromEntries(stdout.split('\n').filter(Boolean).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]))
      const active = (['active', 'activating', 'deactivating', 'failed'] as const).find((a) => a === kv.ActiveState) ?? 'inactive'
      const pid = Number(kv.MainPID)
      return { installed: kv.LoadState !== 'not-found', active, mainPid: pid > 0 ? pid : null, detail: kv.Result && kv.Result !== 'success' ? kv.Result : '' }
    },
    // start держится, пока не отработает ExecStartPost (ComfyUI ответил) — потому отдельный долгий таймаут.
    async start() { try { await ctl(['start', unit], 330_000) } catch (e) { throw new Error(tail(e)) } },
    async stop() { try { await ctl(['stop', unit], 90_000) } catch (e) { throw new Error(tail(e)) } },
    async resetFailed() { await ctl(['reset-failed', unit]) },
  }
}

/** Кто слушает TCP-порт: `ss -ltnp`. Чужого процесса от другого пользователя ss не покажет — тогда null, и ComfyUI «не наш». */
export async function listenerPid(port: number, exec: Exec = run as Exec): Promise<number | null> {
  try {
    const { stdout } = await exec('ss', ['-H', '-ltnp', `sport = :${port}`], { timeout: 5000 })
    const m = /pid=(\d+)/.exec(stdout)
    return m ? Number(m[1]) : null
  } catch {
    return null
  }
}

/** PID процессов `main.py` с рабочей папкой = папка ComfyUI (через /proc): запущенный руками, но ещё не занявший порт. */
export async function mainPyPids(comfyDir: string, procRoot = '/proc'): Promise<number[]> {
  const out: number[] = []
  let names: string[]
  try { names = await readdir(procRoot) } catch { return out }
  const want = resolve(comfyDir)
  await Promise.all(names.filter((n) => /^\d+$/.test(n)).map(async (n) => {
    try {
      const args = (await readFile(join(procRoot, n, 'cmdline'), 'utf8')).split('\0')
      if (!args.some((a) => a === 'main.py' || a.endsWith('/main.py'))) return
      const cwd = await readlink(join(procRoot, n, 'cwd'))
      if (cwd === want || (args.find((a) => a.endsWith('main.py')) ?? '') === join(want, 'main.py')) out.push(Number(n))
    } catch { /* процесс исчез или чужой — не наш случай */ }
  }))
  return out
}

/**
 * Память всей карты по драйверу (шаг 9в): `nvidia-smi`, занято и всего в МиБ, первая карта. ComfyUI её тоже знает, но
 * только пока он поднят; голосу нужно знать её и тогда, когда ComfyUI спит. Нет nvidia-smi или ответ не числа — null:
 * «не знаю» не равно «свободно».
 */
export async function gpuMemory(exec: Exec = run as Exec): Promise<{ usedMb: number; totalMb: number } | null> {
  try {
    const { stdout } = await exec('nvidia-smi', ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits'], { timeout: 5000 })
    const [used, total] = (stdout.split('\n')[0] ?? '').split(',').map((x) => Number(x.trim()))
    return Number.isFinite(used) && Number.isFinite(total) && total! > 0 ? { usedMb: used!, totalMb: total! } : null
  } catch {
    return null
  }
}

const msOf = (t: unknown): number | null => (typeof t === 'number' && t > 0 ? (t < 1e11 ? t * 1000 : t) : null) // секунды или миллисекунды

/** ComfyUI по HTTP: чтение и единственная запись, /free. */
export function comfyHttp(base: string, port: number, exec?: Exec, comfyDir?: string, procRoot = '/proc'): GateIO['comfy'] {
  const get = async (path: string) => {
    const res = await fetch(base + path, { signal: AbortSignal.timeout(2500) })
    if (!res.ok) throw new Error(`${path}: ${res.status}`)
    return res.json() as Promise<any>
  }
  return {
    async probe() {
      let stats: any
      // Слушателя и «поднимающиеся» процессы спрашиваем всегда: ComfyUI, запущенный руками, грузит ноды до того, как займёт порт.
      const [pid, starters] = await Promise.all([listenerPid(port, exec), comfyDir ? mainPyPids(comfyDir, procRoot) : Promise.resolve([])])
      try { stats = await get('/system_stats') } catch { return { up: false, vramUsedMb: null, vramTotalMb: null, running: [], pending: [], lastFinishedMs: null, listenerPid: pid, starterPids: starters } }
      const dev = stats.devices?.[0]
      const mb = (b: unknown) => (typeof b === 'number' ? Math.round(b / 1024 / 1024) : null)
      const total = mb(dev?.vram_total)
      const free = mb(dev?.vram_free)
      const running: RawJob[] = []
      const pending: RawJob[] = []
      let lastFinishedMs: number | null = null
      try {
        const j = await get('/api/jobs?limit=50')
        for (const x of (j.jobs ?? []) as any[]) {
          const job: RawJob = { id: String(x.id), status: x.status, createdMs: msOf(x.create_time), endedMs: msOf(x.execution_end_time) }
          if (x.status === 'in_progress') running.push(job)
          else if (x.status === 'pending') pending.push(job)
          else { const t = job.endedMs ?? job.createdMs; if (t != null && (lastFinishedMs == null || t > lastFinishedMs)) lastFinishedMs = t }
        }
      } catch { /* /api/jobs нет у старой версии — очередь считаем пустой, ComfyUI при этом отвечает */ }
      return { up: true, vramUsedMb: total != null && free != null ? total - free : null, vramTotalMb: total, running, pending, lastFinishedMs, listenerPid: pid, starterPids: starters }
    },
    async free() {
      const res = await fetch(`${base}/free`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ unload_models: true, free_memory: true }), signal: AbortSignal.timeout(10_000) })
      if (!res.ok) throw new Error(`/free: ${res.status}`)
    },
  }
}

/**
 * Прогоны, у которых есть шаг в ComfyUI, чей результат ещё не собран: гасить ComfyUI нельзя — потеряется история задач.
 * Шаг прогона-команды (`commands`) — программа, а не задача ComfyUI: его история ComfyUI не нужна (шаг 9в).
 */
export async function inflightRuns(pool: pg.Pool, commands: string[] = []): Promise<number> {
  const { rows } = await pool.query<{ n: number }>(
    `SELECT count(DISTINCT s.run_id)::int AS n FROM steps s JOIN runs r ON r.id = s.run_id
     WHERE s.status IN ('submitting', 'submitted') AND NOT (r.input->>'pipeline' = ANY($1::text[]))`, [commands])
  return rows[0]!.n
}

/**
 * Всё, что gate читает и пишет в базе. `commands` — пайплайны-команды из каталога: спрос делится по исполнителю (шаг 9в);
 * `cardless` — те из них, кому карта не нужна (шаг 10).
 */
export function dbStore(pool: pg.Pool, name: string, commands: string[] = [], cardless: string[] = []): GateIO['store'] {
  return {
    control: () => readControl(pool, name),
    load: async () => ({ ...(await readLoad(pool, commands, cardless)), inflight: await inflightRuns(pool, commands) }),
    ourJobs: (ids) => ourJobs(pool, ids),
    publish: (p) => publish(pool, name, p),
    clearUp: () => clearUp(pool, name),
    clearHold: () => clearExpiredHold(pool, name),
  }
}

/**
 * Один websocket к ComfyUI с clientId=sepia: проценты приходят только тому, кто поставил задачу (воркер ставит
 * её с client_id 'sepia'). Переподключение — по оборотам gate: упал сокет → на следующем обороте откроем новый.
 */
export class ComfyLive {
  private ws: WebSocket | null = null
  private readonly url: string
  private readonly onMsg: (m: LiveMsg) => void
  private readonly log: (m: string) => void
  constructor(base: string, onMsg: (m: LiveMsg) => void, log: (m: string) => void) {
    this.url = `${base.replace(/^http/, 'ws')}/ws?clientId=sepia`
    this.onMsg = onMsg
    this.log = log
  }
  /** Вызывается каждый оборот: ComfyUI жив — сокет должен быть открыт, нет — закрыт. */
  ensure(up: boolean): void {
    if (!up) { this.close(); return }
    if (this.ws) return
    try {
      const ws = new WebSocket(this.url)
      ws.onmessage = (ev) => { const m = parseLive(ev.data); if (m) this.onMsg(m) }
      ws.onclose = () => { if (this.ws === ws) this.ws = null }
      ws.onerror = () => { this.log('websocket ComfyUI: ошибка, переподключусь'); if (this.ws === ws) this.ws = null }
      this.ws = ws
    } catch (e) {
      this.log(`websocket ComfyUI не открылся: ${e instanceof Error ? e.message : e}`)
    }
  }
  close(): void {
    const ws = this.ws
    this.ws = null
    try { ws?.close() } catch { /* уже закрыт */ }
  }
}

/** Проценты — серверу через NOTIFY: не чаще четырёх раз в секунду на задачу, начало и конец — всегда. */
export function progressNotifier(pool: pg.Pool, log: (m: string) => void, now: () => number = Date.now) {
  const last = new Map<string, number>()
  return (m: LiveMsg) => {
    if (m.t === 'progress') {
      const t = now()
      if (t - (last.get(m.id) ?? 0) < 250 && m.v < m.m) return
      last.set(m.id, t)
    } else last.delete(m.id)
    pool.query("SELECT pg_notify('sepia_progress', $1)", [JSON.stringify(m)]).catch((e) => log(`NOTIFY не ушёл: ${e instanceof Error ? e.message : e}`))
  }
}

export type { GateConfig }
