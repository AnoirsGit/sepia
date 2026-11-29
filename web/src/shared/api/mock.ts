// Подделка всего `Api` в памяти. Нужна, пока настоящего движка нет: экраны живут на ней, а по мере шагов
// курса методы переключаются на сервер в stages.ts. Она не просто отдаёт картинки: прогоны идут по шагам,
// воркер «умирает», ответ «теряется» и сверяется — чтобы экраны видели всё, чему учит курс.
import { unzipSync } from 'fflate'
import type {
  Api, GpuStatus, NewRun, Pipeline, Quote, Run, RunDetail, RunEvent, Step, Upload,
} from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import productScene from '@pipelines/product-scene/pipeline.json'
import brandBanner from '@pipelines/brand-banner/pipeline.json'
import { ApiFail } from './errors'

/** Бюджет прогона по умолчанию, кредитов (1 кредит = 1 с карты): 5 минут, как в примере docs/ui.md. */
export const DEFAULT_BUDGET = 300

export interface MockOptions {
  seed?: number
  now?: () => number
  /** Через сколько мс само делать шаг симуляции; 0 — не делать (тесты зовут `tick()` руками). */
  autoTickMs?: number
  /** Раз в сколько мс рвать поток событий на пару секунд; 0 — не рвать. */
  dropEveryMs?: number
  /** Шансы на каждом шаге: воркер умер / ответ потерялся. */
  chaos?: { died: number; unknown: number }
  /** Положить в начало готовые прогоны (по умолчанию да). */
  seedData?: boolean
}

export interface MockApi extends Api {
  /** Один шаг симуляции (примерно «одна секунда жизни»). */
  tick(): void
  /** Поток событий вверх/вниз: имитация обрыва связи. */
  setStreamUp(up: boolean): void
  stop(): void
}

const pipelines = [upscale, productScene, brandBanner] as unknown as Pipeline[]

// Что показывает страница «Пайплайны» в отметке проверки: одна на месте, одна не проверена, у одной нет модели.
const CHECKS: Record<string, Pipeline['check']> = {
  upscale: { ok: true, missing: [], at: '2026-11-29T09:12:00Z' },
  'product-scene': null,
  'brand-banner': { ok: false, missing: ['loras/qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors'], at: '2026-11-29T09:12:00Z' },
}

/** Детерминированный генератор: с тем же зерном и тесты, и сид-данные одинаковы. */
function mulberry32(a: number) {
  return () => {
    a = (a + 0x6d2b79f5) | 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function fnv(s: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193)
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** Хэш того, что человек разрешил: пайплайн, параметры, значения `each`. Поменялось что-то — хэш другой. */
export function paramsHash(req: NewRun): string {
  const p = Object.keys(req.params).sort().map((k) => `${k}=${String(req.params[k])}`).join('&')
  return fnv(`${req.pipelineId}|${p}|${(req.items ?? []).join(',')}`)
}

/** Картинка-заглушка вместо настоящего результата: градиент от «зерна» + подпись. */
function placeholder(label: string): string {
  const hue = parseInt(fnv(label).slice(0, 4), 16) % 360
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 400"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">` +
    `<stop offset="0" stop-color="hsl(${hue} 35% 30%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360} 40% 14%)"/></linearGradient></defs>` +
    `<rect width="320" height="400" fill="url(#g)"/><text x="160" y="205" fill="#fff" fill-opacity=".55" font-family="monospace" font-size="18" text-anchor="middle">${label.replace(/[<&>]/g, '')}</text></svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

const IMAGE_RE = /\.(png|jpe?g|webp|bmp|gif)$/i
const mimeOf = (n: string) => (/\.png$/i.test(n) ? 'image/png' : /\.webp$/i.test(n) ? 'image/webp' : /\.gif$/i.test(n) ? 'image/gif' : 'image/jpeg')
const blobUrl = (b: Blob) => (typeof URL.createObjectURL === 'function' ? URL.createObjectURL(b) : '')

interface Rec {
  run: Run
  steps: Step[]
  events: RunEvent[]
  progress: number // % текущего шага
  ticksLeft: number
  ticksTotal: number
  chaosRolled: Set<number>
  unknownTicks: number
}

export function createMockApi(opts: MockOptions = {}): MockApi {
  const now = opts.now ?? (() => Date.now())
  const rng = mulberry32(opts.seed ?? 7)
  const chaos = opts.chaos ?? { died: 0.05, unknown: 0.06 }
  const recs = new Map<string, Rec>()
  const subs = new Set<{ runId: string; lastId: number; cb: (e: RunEvent) => void; onState?: (s: 'open' | 'reconnecting') => void }>()
  // Прогоны, которые воркер не берёт: показывают «некому взять» и зависшую сверку всегда, а не по случаю.
  const parked = new Set<string>()
  let eventId = 0
  let streamUp = true
  const iso = (t = now()) => new Date(t).toISOString()
  const hex = (n: number) => Array.from({ length: n }, () => Math.floor(rng() * 16).toString(16)).join('')
  const pipelineOf = (id: string) => {
    const p = pipelines.find((x) => x.id === id)
    if (!p) throw new ApiFail({ error: 'not_found', message: `Нет пайплайна «${id}».` })
    return { ...p, check: CHECKS[p.id] ?? null }
  }

  function emit(rec: Rec, type: RunEvent['type'], payload: Record<string, unknown> = {}, at = now()) {
    const ev: RunEvent = { id: ++eventId, runId: rec.run.id, type, payload, createdAt: iso(at) }
    // step.progress приходит только живьём и после переподключения не повторяется (docs/contract.md).
    if (type !== 'step.progress') rec.events.push(ev)
    for (const s of subs) if (s.runId === rec.run.id && streamUp && ev.id > s.lastId) { s.lastId = ev.id; s.cb(ev) }
  }

  function flush() {
    for (const s of subs) {
      if (!streamUp) continue
      const rec = recs.get(s.runId)
      if (!rec) continue
      for (const ev of rec.events) if (ev.id > s.lastId) { s.lastId = ev.id; s.cb(ev) }
    }
  }

  const touch = (rec: Rec) => { rec.run.updatedAt = iso() }
  /** Копия прогона для клиента: `doneSteps` считается из шагов, чтобы список не ходил за каждым прогоном отдельно. */
  const view = (rec: Rec): Run => ({ ...structuredClone(rec.run), doneSteps: rec.steps.filter((s) => s.status === 'succeeded').length })

  function stepsFor(runId: string, items: Array<string | number>, at: number): Step[] {
    return items.map((item, i) => ({
      runId, seq: i + 1, kind: 'generate', status: 'pending', idempotencyKey: `${runId}:${i + 1}`,
      providerJobId: null, item, result: null, error: null, updatedAt: iso(at),
    }))
  }

  function itemsOf(req: NewRun, p: Pipeline): Array<string | number> {
    if (req.items && req.items.length) return req.items
    if (p.each?.param === 'seed') return [Number(req.params.seed ?? 42)]
    return [0]
  }

  function quoteOf(req: NewRun): Quote {
    const p = pipelineOf(req.pipelineId)
    const items = itemsOf(req, p)
    if (p.each && items.length > p.each.max) {
      throw new ApiFail({ error: 'bad_params', message: `Слишком много значений: у этого пайплайна не больше ${p.each.max}.` })
    }
    const seconds = items.length * p.estSeconds
    return { credits: seconds, seconds, steps: items.length, basis: 'manifest', samples: 0, paramsHash: paramsHash({ ...req, items }) }
  }

  function renumber() {
    // Место в очереди: идущий прогон — 1-й, дальше по времени постановки (как на макете в docs/ui.md).
    const running = [...recs.values()].filter((r) => (r.run.status === 'running' || r.run.status === 'cancelling') && !parked.has(r.run.id)).length
    const queued = [...recs.values()].filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt))
    queued.forEach((r, i) => { r.run.position = running + i + 1 })
    for (const r of recs.values()) if (r.run.status !== 'queued') r.run.position = null
  }

  function makeRec(pipelineId: string, params: Run['params'], items: Array<string | number>, createdAt: number, status: Run['status']): Rec {
    const id = `run_${hex(8)}`
    const p = pipelineOf(pipelineId)
    const run: Run = {
      id, pipelineId, status, params, items, steps: items.length, doneSteps: 0, budgetCredits: DEFAULT_BUDGET, spentCredits: 0,
      attempt: 0, cancelRequested: false, error: null, position: null, createdAt: iso(createdAt), updatedAt: iso(createdAt),
    }
    const total = Math.min(8, Math.max(3, Math.round(p.estSeconds / 8)))
    const rec: Rec = { run, steps: stepsFor(id, items, createdAt), events: [], progress: 0, ticksLeft: total, ticksTotal: total, chaosRolled: new Set(), unknownTicks: 0 }
    recs.set(id, rec)
    return rec
  }

  function seedData() {
    const t = now()
    const min = 60_000
    // Идёт: апскейл 20 файлов, шагов готово 6 из 20.
    const files = Array.from({ length: 20 }, (_, i) => `IMG_${String(412 + i).padStart(4, '0')}.png`)
    const r1 = makeRec('upscale', { model: '4x-UltraSharp.pth' }, files, t - 3 * min, 'running')
    r1.run.attempt = 1
    emit(r1, 'run.queued', {}, t - 3 * min)
    emit(r1, 'run.claimed', { worker: 'w1' }, t - 3 * min + 1000)
    r1.steps.slice(0, 6).forEach((s, i) => {
      s.status = 'succeeded'; s.providerJobId = `cf-${hex(6)}`
      s.result = { url: placeholder(String(s.item)), seconds: 6 }
      r1.run.spentCredits += 6
      emit(r1, 'step.submitted', { seq: s.seq }, t - 3 * min + 2000 + i * 7000)
      emit(r1, 'step.succeeded', { seq: s.seq, seconds: 6 }, t - 3 * min + 8000 + i * 7000)
    })
    const s7 = r1.steps[6]!
    s7.status = 'submitted'; s7.providerJobId = `cf-${hex(6)}`
    emit(r1, 'step.submitted', { seq: 7 }, t - 20_000)
    r1.progress = 33; r1.ticksLeft = 1; r1.ticksTotal = 3
    r1.chaosRolled.add(7)

    // В очереди: баннер, 1 сид — и товар в сцене, 8 сидов, ждёт согласия (400 с при лимите 300).
    const r2 = makeRec('brand-banner', { image1: 'sneaker.png', prompt: 'тёплый свет, ткань, место сверху под заголовок', width: 1024, height: 1280 }, [42], t - 4 * min, 'queued')
    emit(r2, 'run.queued', {}, t - 4 * min)
    const r3 = makeRec('product-scene', { image: 'jar.png', prompt: 'белый мрамор, вода, мягкий утренний свет', width: 1024, height: 1280 }, [1, 2, 3, 4, 5, 6, 7, 8], t - 2 * min, 'waiting_approval')
    emit(r3, 'run.queued', {}, t - 2 * min)
    emit(r3, 'run.waiting_approval', { credits: 400, budget: DEFAULT_BUDGET }, t - 2 * min + 500)

    // Закончены: удачный, упавший, остановленный.
    const r4 = makeRec('product-scene', { image: 'bottle.png', prompt: 'шёлк, тёплый свет', width: 1024, height: 1280 }, [11, 12, 13], t - 55 * min, 'succeeded')
    r4.run.attempt = 2
    emit(r4, 'run.queued', {}, t - 55 * min)
    emit(r4, 'run.claimed', { worker: 'w1' }, t - 55 * min + 1000)
    r4.steps.forEach((s, i) => {
      s.status = 'succeeded'; s.providerJobId = `cf-${hex(6)}`
      s.result = { url: placeholder(`сид ${s.item}`), seconds: 47 + i * 3 }
      r4.run.spentCredits += s.result.seconds
      emit(r4, 'step.submitted', { seq: s.seq }, t - 54 * min + i * 55_000)
      if (i === 1) emit(r4, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' }, t - 54 * min + i * 55_000 + 20_000)
      emit(r4, 'step.succeeded', { seq: s.seq, seconds: s.result.seconds }, t - 54 * min + i * 55_000 + 48_000)
    })
    emit(r4, 'run.succeeded', {}, t - 51 * min)
    const r5 = makeRec('brand-banner', { image1: 'cream.png', prompt: 'травы, тёмный камень', width: 1024, height: 1280 }, [7], t - 90 * min, 'failed')
    r5.run.error = 'нет файла модели: loras/qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors'
    r5.run.attempt = 1
    r5.steps[0]!.status = 'failed'; r5.steps[0]!.error = r5.run.error
    emit(r5, 'run.queued', {}, t - 90 * min)
    emit(r5, 'run.claimed', { worker: 'w1' }, t - 90 * min + 1000)
    emit(r5, 'step.failed', { seq: 1, error: r5.run.error }, t - 90 * min + 3000)
    emit(r5, 'run.failed', { error: r5.run.error }, t - 90 * min + 3500)
    const r6 = makeRec('upscale', { model: '4xLSDIR.pth' }, ['a.png', 'b.png', 'c.png', 'd.png'], t - 130 * min, 'cancelled')
    r6.run.attempt = 1
    r6.steps[0]!.status = 'succeeded'; r6.steps[0]!.result = { url: placeholder('a.png'), seconds: 6 }; r6.run.spentCredits = 6
    r6.steps.slice(1).forEach((s) => { s.status = 'cancelled' })
    emit(r6, 'run.queued', {}, t - 130 * min)
    emit(r6, 'run.claimed', {}, t - 130 * min + 1000)
    emit(r6, 'run.cancel_requested', {}, t - 129 * min)
    emit(r6, 'run.cancelled', { spent: 6 }, t - 129 * min + 3000)

    // Состояния настоящего движка (docs/ui.md): всегда на виду, не по случаю. Воркер их не трогает.
    // 1) Некому взять: в очереди давно, воркер не запущен. Причину кладём в `error` — отдельного поля в Run нет.
    const r7 = makeRec('upscale', { model: '4x-UltraSharp.pth' }, ['x1.png', 'x2.png'], t - 20 * min, 'queued')
    r7.run.error = 'некому взять: воркер не запущен'
    emit(r7, 'run.queued', {}, t - 20 * min)
    parked.add(r7.run.id)
    // 2) Шаг unknown: ответ потерялся, сверка не помогла.
    const r8 = makeRec('product-scene', { image: 'tube.png', prompt: 'камень, вода, холодный свет', width: 1024, height: 1280 }, [21, 22, 23], t - 6 * min, 'running')
    r8.run.attempt = 2
    emit(r8, 'run.queued', {}, t - 6 * min)
    emit(r8, 'run.claimed', { worker: 'w1' }, t - 6 * min + 1000)
    const a = r8.steps[0]!
    a.status = 'succeeded'; a.providerJobId = `cf-${hex(6)}`; a.result = { url: placeholder('сид 21'), seconds: 49 }; r8.run.spentCredits = 49
    emit(r8, 'step.submitted', { seq: 1 }, t - 6 * min + 2000)
    emit(r8, 'step.succeeded', { seq: 1, seconds: 49 }, t - 5 * min)
    emit(r8, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' }, t - 4 * min)
    r8.steps[1]!.status = 'unknown'; r8.steps[1]!.providerJobId = `cf-${hex(6)}`
    emit(r8, 'step.submitted', { seq: 2 }, t - 4 * min + 5000)
    emit(r8, 'step.unknown', { seq: 2, reason: 'ответ провайдера потерялся, сверка не нашла задачу' }, t - 3 * min)
    parked.add(r8.run.id)
    // 3) Готово частично: 4 из 5, один шаг упал.
    const r9 = makeRec('upscale', { model: '4xLSDIR.pth' }, ['p1.png', 'p2.png', 'p3.png', 'p4.png', 'p5.png'], t - 25 * min, 'failed')
    r9.run.attempt = 1; r9.run.error = 'шаг 3 упал: файл повреждён'
    emit(r9, 'run.queued', {}, t - 25 * min)
    emit(r9, 'run.claimed', {}, t - 25 * min + 1000)
    r9.steps.forEach((s, i) => {
      s.providerJobId = `cf-${hex(6)}`
      emit(r9, 'step.submitted', { seq: s.seq }, t - 24 * min + i * 8000)
      if (i === 2) { s.status = 'failed'; s.error = 'файл повреждён: не открывается как картинка'; emit(r9, 'step.failed', { seq: 3, error: s.error }, t - 24 * min + i * 8000 + 3000) }
      else { s.status = 'succeeded'; s.result = { url: placeholder(String(s.item)), seconds: 6 }; r9.run.spentCredits += 6; emit(r9, 'step.succeeded', { seq: s.seq, seconds: 6 }, t - 24 * min + i * 8000 + 6000) }
    })
    emit(r9, 'run.failed', { error: r9.run.error }, t - 23 * min)
    renumber()
  }

  function finalizeCancel(rec: Rec) {
    for (const s of rec.steps) if (s.status !== 'succeeded' && s.status !== 'failed') { s.status = 'cancelled'; s.updatedAt = iso() }
    rec.run.status = 'cancelled'
    touch(rec)
    emit(rec, 'run.cancelled', { spent: Math.round(rec.run.spentCredits) })
  }

  function tick() {
    for (const rec of recs.values()) if (rec.run.status === 'cancelling') finalizeCancel(rec)

    let active = [...recs.values()].find((r) => r.run.status === 'running' && !parked.has(r.run.id))
    if (!active) {
      active = [...recs.values()].filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).sort((a, b) => a.run.createdAt.localeCompare(b.run.createdAt))[0]
      if (active) {
        active.run.status = 'running'
        active.run.attempt += 1
        touch(active)
        emit(active, 'run.claimed', { worker: 'w1' })
      }
    }
    if (active) advance(active)
    renumber()
    flush()
  }

  function advance(rec: Rec) {
    const step = rec.steps.find((s) => s.status !== 'succeeded')
    if (!step) {
      rec.run.status = 'succeeded'; touch(rec); emit(rec, 'run.succeeded'); return
    }
    const p = pipelineOf(rec.run.pipelineId)
    step.updatedAt = iso(); touch(rec)
    if (step.status === 'pending') {
      step.status = 'submitted'; step.providerJobId = `cf-${hex(6)}`
      rec.progress = 0; rec.ticksLeft = rec.ticksTotal
      emit(rec, 'step.submitted', { seq: step.seq, providerJobId: step.providerJobId })
      return
    }
    if (step.status === 'unknown') {
      // Сверка: спросили провайдера, задача у него есть — продолжаем ждать её, заново НЕ отправляем.
      if (--rec.unknownTicks > 0) return
      step.status = 'submitted'
      emit(rec, 'step.reconciled', { seq: step.seq, found: true })
      return
    }
    if (step.status !== 'submitted') return
    if (!rec.chaosRolled.has(step.seq)) {
      rec.chaosRolled.add(step.seq)
      const r = rng()
      if (r < chaos.died) {
        rec.run.attempt += 1
        emit(rec, 'run.reclaimed', { from: 'w1', to: 'w2', reason: 'воркер умер, аренда истекла' })
      } else if (r < chaos.died + chaos.unknown) {
        step.status = 'unknown'; rec.unknownTicks = 3
        emit(rec, 'step.unknown', { seq: step.seq, reason: 'ответ провайдера потерялся' })
        return
      }
    }
    rec.ticksLeft -= 1
    rec.progress = Math.round(100 * (1 - Math.max(0, rec.ticksLeft) / rec.ticksTotal))
    rec.run.spentCredits += p.estSeconds / rec.ticksTotal
    if (rec.ticksLeft > 0) { emit(rec, 'step.progress', { seq: step.seq, progress: rec.progress }); return }
    step.status = 'succeeded'
    step.result = { url: placeholder(typeof step.item === 'number' && p.each?.param === 'seed' ? `сид ${step.item}` : String(step.item)), seconds: p.estSeconds }
    emit(rec, 'step.succeeded', { seq: step.seq, seconds: p.estSeconds })
    if (rec.steps.every((s) => s.status === 'succeeded')) {
      rec.run.status = 'succeeded'; emit(rec, 'run.succeeded')
    }
  }

  const copy = <T,>(x: T): T => structuredClone(x)
  const get = (id: string) => {
    const r = recs.get(id)
    if (!r) throw new ApiFail({ error: 'not_found', message: `Прогона ${id} нет.` })
    return r
  }

  if (opts.seedData !== false) seedData()
  let timer: ReturnType<typeof setInterval> | undefined
  let dropper: ReturnType<typeof setInterval> | undefined
  const setStreamUp = (up: boolean) => {
    streamUp = up
    for (const s of subs) s.onState?.(up ? 'open' : 'reconnecting')
    if (up) flush()
  }
  if (opts.autoTickMs) timer = setInterval(tick, opts.autoTickMs)
  if (opts.dropEveryMs) {
    dropper = setInterval(() => {
      if (subs.size === 0) return
      setStreamUp(false)
      setTimeout(() => setStreamUp(true), 3500)
    }, opts.dropEveryMs)
  }

  return {
    tick,
    setStreamUp,
    stop() { if (timer) clearInterval(timer); if (dropper) clearInterval(dropper) },

    async health() { return { ok: true as const, version: 'mock', db: 'up' as const } },

    async gpu(): Promise<GpuStatus> {
      const list = [...recs.values()]
      const running = list.filter((r) => (r.run.status === 'running' || r.run.status === 'cancelling') && !parked.has(r.run.id)).length
      const pending = list.filter((r) => r.run.status === 'queued' && !parked.has(r.run.id)).length
      return {
        comfy: 'up', device: 'RTX 5060 Ti', vramTotalMb: 16384,
        vramFreeMb: running ? 2100 + Math.round(rng() * 300) : 15100,
        queueRunning: running,
        // +1: чужая задача в очереди ComfyUI, которую sepia не трогает (правило 8 контракта).
        queuePending: pending + 1,
      }
    },

    async listPipelines() { return pipelines.map((p) => pipelineOf(p.id)) },
    async getPipeline(id) { return pipelineOf(id) },

    async upload(file, name): Promise<Upload[]> {
      if (/\.zip$/i.test(name) || file.type === 'application/zip' || file.type === 'application/x-zip-compressed') {
        let entries: Record<string, Uint8Array>
        try {
          entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: (f) => IMAGE_RE.test(f.name) && !f.name.includes('__MACOSX') })
        } catch {
          throw new ApiFail({ error: 'bad_params', message: 'Не удалось открыть архив. Нужен обычный zip.' })
        }
        const out = Object.entries(entries).map(([path, bytes]): Upload => {
          const base = path.split('/').pop() ?? path
          return { name: base, original: base, bytes: bytes.length, url: blobUrl(new Blob([bytes.slice().buffer], { type: mimeOf(base) })) }
        })
        if (!out.length) throw new ApiFail({ error: 'bad_params', message: 'В архиве нет картинок.' })
        if (out.length > 500) throw new ApiFail({ error: 'bad_params', message: 'В архиве больше 500 файлов. Раздели его на части.' })
        return out
      }
      if (!file.type.startsWith('image/') && !IMAGE_RE.test(name)) {
        throw new ApiFail({ error: 'bad_params', message: 'Нужна картинка (png, jpg, webp) или zip с картинками.' })
      }
      return [{ name, original: name, bytes: file.size, url: blobUrl(file) }]
    },

    async quote(req) { return quoteOf(req) },

    async createRun(req) {
      const p = pipelineOf(req.pipelineId)
      const q = quoteOf(req)
      const items = itemsOf(req, p)
      const budget = req.budgetCredits ?? DEFAULT_BUDGET
      const over = q.credits > budget
      const rec = makeRec(req.pipelineId, req.params, items, now(), over ? 'waiting_approval' : 'queued')
      rec.run.budgetCredits = budget
      emit(rec, 'run.queued')
      if (over) emit(rec, 'run.waiting_approval', { credits: q.credits, budget })
      renumber()
      return view(rec)
    },

    async listRuns() {
      return [...recs.values()].map(view).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    },

    async getRun(id): Promise<RunDetail> {
      const r = get(id)
      return copy({ run: view(r), steps: r.steps, events: r.events })
    },

    async cancelRun(id) {
      const r = get(id)
      if (['queued', 'running', 'waiting_approval'].includes(r.run.status)) {
        r.run.status = 'cancelling'; r.run.cancelRequested = true; touch(r)
        emit(r, 'run.cancel_requested')
        renumber()
      }
      return view(r)
    },

    async approveRun(id, hash) {
      const r = get(id)
      if (r.run.status !== 'waiting_approval') throw new ApiFail({ error: 'bad_params', message: 'Этому прогону согласие не нужно.' })
      if (hash !== paramsHash({ pipelineId: r.run.pipelineId, params: r.run.params, items: r.run.items })) {
        throw new ApiFail({ error: 'approval_mismatch', message: 'Параметры изменились после согласия. Разреши ещё раз.' })
      }
      r.run.status = 'queued'; touch(r)
      emit(r, 'run.approved', { paramsHash: hash })
      renumber()
      return view(r)
    },

    subscribe(runId, afterId, onEvent, onState) {
      const sub = { runId, lastId: afterId, cb: onEvent, onState }
      subs.add(sub)
      onState?.(streamUp ? 'open' : 'reconnecting')
      queueMicrotask(flush) // догнать пропущенное после afterId
      return () => { subs.delete(sub) }
    },
  }
}
