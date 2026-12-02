// Воркер: бесконечный цикл «взять прогон → вести его под пульсом → закончить».
// Сам прогон ведёт `work` — на шаге 1 это заглушка (прогон сразу завершается), на шаге 1б — апскейл.
import type pg from 'pg'
import { claim, finish, heartbeat, type Lease } from './lease.ts'

export interface WorkerOptions {
  owner: string // имя воркера: видно в базе в lease_owner и в событиях
  leaseSeconds: number // сколько живёт аренда без пульса
  idleMs: number // пауза, когда брать нечего
  exclusive?: boolean // одна карта — один прогон: не брать новый, пока жив другой
  /** Работа над прогоном. `alive()` — не забрали ли аренду: долгая работа проверяет её между кусками. */
  work: (lease: Lease, alive: () => boolean) => Promise<void>
  log?: (m: string) => void
  stop?: AbortSignal
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true })
  })

/** Ведёт один прогон: пульс каждую треть аренды, чтобы пропуск одного пульса не стоил аренды. */
export async function runOne(pool: pg.Pool, lease: Lease, o: WorkerOptions): Promise<'done' | 'lost'> {
  const log = o.log ?? (() => {})
  let lost = false
  const pulse = setInterval(async () => {
    try {
      if (!(await heartbeat(pool, lease, o.leaseSeconds))) lost = true
    } catch (e) {
      log(`пульс не прошёл: ${e instanceof Error ? e.message : e}`) // база моргнула — следующий пульс попробует снова
    }
  }, (o.leaseSeconds * 1000) / 3)
  try {
    await o.work(lease, () => !lost)
    if (lost) return 'lost'
    // finish вернёт false, если, пока мы работали, аренду забрал другой: тогда мы — опоздавший.
    return (await finish(pool, lease, { status: 'succeeded' })) ? 'done' : 'lost'
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    log(`прогон ${lease.runId} упал: ${msg}`)
    return (await finish(pool, lease, { status: 'failed', error: msg })) ? 'done' : 'lost'
  } finally {
    clearInterval(pulse)
  }
}

export async function workerLoop(pool: pg.Pool, o: WorkerOptions): Promise<void> {
  const log = o.log ?? (() => {})
  while (!o.stop?.aborted) {
    let lease: Lease | null = null
    try {
      lease = await claim(pool, o.owner, o.leaseSeconds, { exclusive: o.exclusive })
    } catch (e) {
      log(`не смог взять прогон: ${e instanceof Error ? e.message : e}`)
    }
    if (!lease) {
      await sleep(o.idleMs, o.stop)
      continue
    }
    log(`взял прогон ${lease.runId}, попытка ${lease.attempt}`)
    const outcome = await runOne(pool, lease, o)
    log(outcome === 'done' ? `закончил ${lease.runId}` : `прогон ${lease.runId} уже ведёт другой воркер — бросаю`)
  }
}
