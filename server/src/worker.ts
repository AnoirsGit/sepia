// Воркер: бесконечный цикл «взять прогон → вести его под пульсом → закончить».
// Сам прогон ведёт `work` — на шаге 1 это заглушка (прогон сразу завершается), на шаге 1б — апскейл.
import type pg from 'pg'
import { claim, finish, finishCancelled, heartbeat, NeedsApproval, peekNext, release, RunCancelled, type Lease } from './lease.ts'
import { markBack, markWaiting, type WaitingEvent } from './runs.ts'

/** Почему прогон ждёт: фраза для человека и событие — ComfyUI или пауза (по умолчанию) либо память карты (шаг 9в). */
export interface Waiting { reason: string; event?: WaitingEvent }

export interface WorkerOptions {
  owner: string // имя воркера: видно в базе в lease_owner и в событиях
  leaseSeconds: number // сколько живёт аренда без пульса
  idleMs: number // пауза, когда брать нечего
  exclusive?: boolean // одна карта — один прогон: не брать новый, пока жив другой
  /** Работа над прогоном. `alive()` — не забрали ли аренду: долгая работа проверяет её между кусками. */
  /**
   * Готова ли карта принять работу. Нет — прогон не берётся, воркер ждёт с нарастающей паузой. `next` — прогон, который
   * воркер возьмёт следующим (null — брать нечего): готовность зависит от вида его исполнителя (шаг 9в) — графу нужен
   * ComfyUI, команде — нет.
   */
  ready?: (next: { runId: string; pipelineId: string; vramGb?: number } | null) => Promise<boolean | ({ ok: boolean } & Partial<Waiting>)>
  /** Ошибка работы — «нет связи», пауза, нет памяти? Тогда причина (текст или с событием), и прогон отпускается назад в очередь, а не падает. */
  waiting?: (e: unknown) => string | Waiting | null
  /** Как часто смотреть в базу, не нажат ли «Стоп» (шаг 4). Флаг лежит в строке прогона и переживает смерть воркера. */
  stopPollMs?: number
  /** `stopping()` — нажат ли «Стоп»: работа проверяет его в безопасных точках и, остановившись, бросает RunCancelled. */
  work: (lease: Lease, alive: () => boolean, stopping: () => boolean) => Promise<void>
  log?: (m: string) => void
  stop?: AbortSignal
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(r, ms)
    signal?.addEventListener('abort', () => { clearTimeout(t); r() }, { once: true })
  })

/** Ведёт один прогон: пульс каждую треть аренды, чтобы пропуск одного пульса не стоил аренды. */
export async function runOne(pool: pg.Pool, lease: Lease, o: WorkerOptions): Promise<'done' | 'lost' | 'waiting'> {
  const log = o.log ?? (() => {})
  let lost = false
  const pulse = setInterval(async () => {
    try {
      if (!(await heartbeat(pool, lease, o.leaseSeconds))) lost = true
    } catch (e) {
      log(`пульс не прошёл: ${e instanceof Error ? e.message : e}`) // база моргнула — следующий пульс попробует снова
    }
  }, (o.leaseSeconds * 1000) / 3)
  // «Стоп», слой 2 — код (урок 04, п. 2): отмена кооперативная. Воркер сам читает флаг из строки прогона и отдаёт его
  // работе; сигнал от сервера воркеру не нужен, поэтому «Стоп» дойдёт и до воркера, который взял прогон после смерти прежнего.
  let stopping = lease.cancelling === true
  const checkStop = async () => {
    try {
      const { rows } = await pool.query<{ cancel_requested: boolean }>('SELECT cancel_requested FROM runs WHERE id = $1 AND lease_owner = $2 AND attempt = $3', [lease.runId, lease.owner, lease.attempt])
      if (rows[0]?.cancel_requested) stopping = true
    } catch { /* база моргнула — спросим на следующем тике */ }
  }
  await checkStop()
  const stopPoll = setInterval(checkStop, o.stopPollMs ?? 500)
  try {
    await o.work(lease, () => !lost, () => stopping)
    if (lost) return 'lost'
    // finish вернёт false, если, пока мы работали, аренду забрал другой: тогда мы — опоздавший.
    if (await finish(pool, lease, { status: 'succeeded' })) return 'done'
    // …или если «Стоп» выиграл гонку у «готово»: прогон уже `cancelling`, записать `succeeded` нельзя — заканчиваем отменой.
    return (await finishCancelled(pool, lease)) ? 'done' : 'lost'
  } catch (e) {
    if (e instanceof RunCancelled) {
      log(`прогон ${lease.runId} остановлен по «Стоп»`)
      return (await finishCancelled(pool, lease)) ? 'done' : 'lost'
    }
    // Прогон ждёт согласия человека (шаг 5): исполнитель уже поставил его в waiting_approval и снял аренду.
    if (e instanceof NeedsApproval) return 'waiting'
    const msg = e instanceof Error ? e.message : String(e)
    const w = o.waiting?.(e) ?? null
    if (w !== null) {
      // Связи нет — не провал. Отпускаем под тем же ограждением, что finish; опоздавший отпустить не сможет.
      const why: Waiting = typeof w === 'string' ? { reason: w } : w
      log(`прогон ${lease.runId}: ${why.reason} — отпускаю в очередь`)
      return (await release(pool, lease, why.reason, why.event)) ? 'waiting' : 'lost'
    }
    log(`прогон ${lease.runId} упал: ${msg}`)
    return (await finish(pool, lease, { status: 'failed', error: msg })) ? 'done' : 'lost'
  } finally {
    clearInterval(pulse)
    clearInterval(stopPoll)
  }
}

export async function workerLoop(pool: pg.Pool, o: WorkerOptions): Promise<void> {
  const log = o.log ?? (() => {})
  let downSince: Date | null = null // не null — карта недоступна; одна строка в лог на смену состояния, не на тик
  let downReason = ''
  let pause = o.idleMs
  while (!o.stop?.aborted) {
    if (o.ready) {
      let ok = false
      let why: string | undefined
      let event: WaitingEvent | undefined
      let head: string | null = null
      try {
        const next = await peekNext(pool).catch(() => null)
        head = next?.runId ?? null
        const r = await o.ready(next)
        ok = typeof r === 'boolean' ? r : r.ok
        if (typeof r !== 'boolean') { why = r.reason; event = r.event }
      } catch { /* проверка упала — считаем, что карта не готова */ }
      if (!ok) {
        try {
          if (!downSince) downSince = new Date()
          const reason = why || 'не отвечает'
          if (reason !== downReason) { downReason = reason; log(reason === 'не отвечает' ? 'ComfyUI не отвечает — прогоны не беру, жду' : `прогоны не беру: ${reason}`) }
          await markWaiting(pool, downSince, reason, event)
        } catch (e) {
          log(`не смог записать причину ожидания: ${e instanceof Error ? e.message : e}`)
        }
        // Растёт пауза между проверками карты, а очередь смотрим каждый оборот: первым мог встать прогон, которому хватает
        // того, что есть, — команде спящий ComfyUI не нужен, и ждать за него до 15 с ей незачем (шаг 9д).
        for (const end = Date.now() + pause; Date.now() < end && !o.stop?.aborted;) {
          await sleep(Math.min(o.idleMs, end - Date.now()), o.stop)
          const next = await peekNext(pool).catch(() => null)
          if (next && next.runId !== head) break
        }
        pause = Math.min(pause * 2, 15_000)
        continue
      }
      pause = o.idleMs
      if (downSince) {
        log(downReason === 'не отвечает' ? 'ComfyUI снова отвечает' : `дождался (${downReason}) — беру прогоны`) // причина бывает и не про ComfyUI: память карты, шаг 9в
        downSince = null
        downReason = ''
        try { await markBack(pool) } catch (e) { log(`не смог снять причину ожидания: ${e instanceof Error ? e.message : e}`) }
      }
    }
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
    if (outcome === 'waiting') await sleep(o.idleMs, o.stop) // без паузы упавший вызов крутился бы по кругу
    else log(outcome === 'done' ? `закончил ${lease.runId}` : `прогон ${lease.runId} уже ведёт другой воркер — бросаю`)
  }
}
