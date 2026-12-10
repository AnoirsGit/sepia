// Провайдер «настоящий ComfyUI»: загрузить файл, поставить граф, дождаться, забрать результат.
//
// Шаг 2 («Дубля не будет»): `submit` принимает свой номер задачи (prompt_id) — его считает execute.ts из ключа
// шага. ComfyUI дубль по номеру НЕ отсекает (проверено по server.py v0.46: одинаковый prompt_id ставится в очередь
// дважды), поэтому защита — не в номере, а в сверке до отправки: `job()` спрашивает, что с этим номером,
// `findOutput()` — не лежит ли уже файл результата. Сверку и решение «слать ли» ведёт execute.ts.
//
// Чужие задачи в очереди ComfyUI не трогаем: ни /interrupt, ни /free, ни удаления (контракт, правило 8).

import type { Failure } from '../../../shared/types.ts'

export interface ComfyFile {
  filename: string
  subfolder: string
  type: string // output | temp | input
}

/** Текст, который нода показала в истории ComfyUI (`outputs[номер].text`, шаг 13а): так отдаёт результат `PreviewAny`. */
export interface ComfyText {
  node: string // номер ноды в графе: по нему исполнитель берёт текст именно выходной ноды пайплайна
  text: string
}

export interface ComfyOutcome {
  files: ComfyFile[]
  texts: ComfyText[] // текстовые выходы: файла у них нет, текст живёт только в истории задачи
  gpuSeconds: number // по отметкам самого ComfyUI: от начала до конца исполнения, без ожидания в очереди
}

/**
 * Ответ ComfyUI, который не «готово». `failure` — вид сбоя из закрытого списка (шаг 6), его ставит тот, кто понял, что
 * случилось; по умолчанию — служебный вызов ответил не так. `gpuSeconds` — сколько карта отработала до сбоя.
 */
export class ComfyError extends Error {
  readonly failure: Failure
  readonly gpuSeconds: number
  constructor(message: string, failure: Failure = 'provider_error', gpuSeconds = 0) { super(message); this.failure = failure; this.gpuSeconds = gpuSeconds }
}

/** Задача, которую мы ждали, пропала из очереди и истории ComfyUI (перезапуск, чистка истории). Это повод сверить, не повод ждать вечно. */
export class ComfyJobLost extends ComfyError {}

/** Задачу прервали (`execution_interrupted`): по нашему «Стоп» или руками в ComfyUI. Сколько карта успела поработать — в `gpuSeconds`. */
export class ComfyInterrupted extends ComfyError {
  constructor(gpuSeconds: number) { super('задачу прервали в ComfyUI до конца расчёта', 'interrupted', gpuSeconds) }
}

/** Пока ждали задачу, человек нажал «Стоп» (шаг 4). Не ошибка ComfyUI: исполнитель дальше гасит задачу по её номеру. */
export class StopRequested extends Error {
  promptId: string | null // null — задача ещё не отправлена, гасить нечего
  constructor(promptId: string | null) { super('нажат «Стоп»'); this.promptId = promptId }
}

/** Что ComfyUI знает о задаче: ждёт, считается, закончилась (успех/ошибка/отмена) или о ней нет ничего. */
/** Срок шага вышел (шаг 5): задача считается дольше, чем ей отведено. Гасить её и писать итог — дело исполнителя. */
export class StepDeadline extends Error {
  readonly promptId: string
  readonly limitMs: number
  constructor(promptId: string, limitMs: number) { super(`срок шага вышел: задача ${promptId} считается дольше ${Math.round(limitMs / 1000)} с`); this.promptId = promptId; this.limitMs = limitMs }
}

export type JobState = 'pending' | 'in_progress' | 'completed' | 'failed' | 'cancelled' | 'absent'

/**
 * Связи с ComfyUI нет: отказ соединения, обрыв, сам HTTP-вызов не уложился во время. Это НЕ ошибка ComfyUI:
 * он не сказал «граф плохой», он просто не ответил. Воркер за такое отпускает аренду (release), а не ставит failed.
 */
export class ComfyUnreachable extends ComfyError {}

const CALL_MS = 10_000 // обычный вызов: ответ на «поставить» и «спросить историю» приходит за миллисекунды
const IDLE_MS = 60_000 // файлы большие (ролик на сотни мегабайт): общего срока нет, обрыв — это 60 с без единого байта

/** Сетевой сбой или тишина — ComfyUnreachable, а не случайный TypeError. */
const unreachable = (e: unknown) => new ComfyUnreachable(`ComfyUI не отвечает: ${e instanceof Error ? (e.cause instanceof Error ? e.cause.message : e.message) : e}`)

/**
 * fetch для больших тел: срок не на всё тело, а на тишину. Таймер (подключение, заголовки, каждый кусок тела)
 * сбрасывается при любом движении байтов; `touch` отдаётся телу запроса и читателю ответа. Раньше общий срок в 120 с
 * превращал медленную, но живую загрузку в ComfyUnreachable: прогон отпускали и грузили заново без конца.
 */
async function callIdle<T>(url: string, init: RequestInit, idleMs: number, run: (res: Response, touch: () => void) => Promise<T>, body?: (touch: () => void) => BodyInit): Promise<T> {
  const ac = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  let finished = false // после конца вызова тело запроса могло ещё дёрнуть touch — нового таймера тишины заводить нельзя
  const touch = () => { if (finished) return; clearTimeout(timer); timer = setTimeout(() => ac.abort(new Error(`${idleMs / 1000} с без данных`)), idleMs) }
  touch()
  try {
    const res = await fetch(url, { ...init, ...(body ? { body: body(touch), duplex: 'half' } : {}), signal: ac.signal } as RequestInit)
    touch()
    return await run(res, touch)
  } catch (e) {
    if (e instanceof ComfyError) throw e
    throw unreachable(ac.signal.aborted ? ac.signal.reason : e)
  } finally {
    finished = true
    clearTimeout(timer)
    // Шаг 6б: ответ получен и разобран (или отвергнут) — тело запроса больше не нужно. ComfyUI на 413 отвечает, не дочитав
    // тело, а наш поток тела продолжал звать touch() и заново заводил таймер тишины — он и держал процесс после SIGTERM
    // (`finished` выше). Отмена вдобавок закрывает сокет и останавливает поток тела. Ответ к этому месту уже прочитан
    // целиком внутри `run`, так что ей нечего оборвать.
    ac.abort()
  }
}

/** fetch, у которого сетевые сбои и таймаут — это ComfyUnreachable, а не случайный TypeError. */
async function call(url: string, init: RequestInit = {}, ms = CALL_MS): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ms) })
  } catch (e) {
    throw unreachable(e)
  }
}

/** Готов ли ComfyUI принять работу: отвечает ли /system_stats. Короткий таймаут — это проверка, не работа. */
export async function comfyReady(base: string, ms = 2000): Promise<boolean> {
  try {
    return (await call(`${base}/system_stats`, {}, ms)).ok
  } catch {
    return false
  }
}

export class ComfyClient {
  private readonly base: string
  private readonly pollMs: number
  private readonly idleMs: number
  constructor(base: string, pollMs = 500, idleMs = IDLE_MS) {
    this.base = base
    this.pollMs = pollMs
    this.idleMs = idleMs
  }

  /** Положить файл в папку input/sepia ComfyUI. Возвращает имя, которое подставляется в ноду загрузки. */
  async upload(source: Uint8Array | Blob, name: string): Promise<string> {
    // Multipart собираем сами и льём потоком: так видно, когда байты уходят (таймер тишины), и файл не лежит в памяти целиком.
    // Blob поверх файла (fs.openAsBlob) читается с диска кусками.
    const blob = source instanceof Blob ? source : new Blob([source as Uint8Array<ArrayBuffer>])
    const boundary = `----sepia${Math.random().toString(16).slice(2)}${Date.now().toString(16)}`
    const enc = new TextEncoder()
    const field = (k: string, v: string) => `--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`
    // subfolder: наши входы — в своей подпапке; overwrite: без него ComfyUI переименует занятое имя в «имя (1).png».
    const head = enc.encode(`${field('subfolder', 'sepia')}${field('overwrite', 'true')}--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${name.replace(/["\r\n]/g, '_')}"\r\nContent-Type: ${blob.type || 'application/octet-stream'}\r\n\r\n`)
    const tail = enc.encode(`\r\n--${boundary}--\r\n`)
    const stream = (touch: () => void) => {
      const reader = blob.stream().getReader()
      let step = 0
      let rest: Uint8Array = new Uint8Array(0)
      return new ReadableStream<Uint8Array>({
        async pull(ctl) {
          touch()
          if (step === 0) { step = 1; ctl.enqueue(head); return }
          if (step === 1) {
            // Куски не крупнее 64 КБ: тянет их сеть по мере отправки, и каждый вызов — знак, что байты идут.
            if (rest.length === 0) {
              const { done, value } = await reader.read()
              if (!done) rest = value
            }
            if (rest.length > 0) { ctl.enqueue(rest.subarray(0, 65_536)); rest = rest.subarray(65_536); return }
            step = 2
            ctl.enqueue(tail)
            return
          }
          ctl.close()
        },
        cancel: (r) => reader.cancel(r),
      })
    }
    return callIdle(`${this.base}/upload/image`, { method: 'POST', headers: { 'content-type': `multipart/form-data; boundary=${boundary}` } }, this.idleMs, async (res) => {
      // 02.12: три видео упали здесь. Починка уже есть — ComfyUI на этом же ПК получает файл ссылкой в свой input.
      if (res.status === 413) throw new ComfyError('файл больше, чем принимает загрузка ComfyUI (--max-upload-size). ComfyUI на этом же ПК — запустите воркер с COMFY_INPUT_DIR=<папка input ComfyUI>, и файл ляжет туда ссылкой, без загрузки', 'input_too_large')
      if (!res.ok) throw new ComfyError(`загрузка файла: ответ ${res.status}`)
      const j = (await res.json()) as { name: string; subfolder?: string }
      return j.subfolder ? `${j.subfolder}/${j.name}` : j.name
    }, stream)
  }

  /**
   * Поставить граф в очередь ComfyUI под нашим номером (`promptId` — UUID из ключа шага). Без номера ComfyUI выдаст свой.
   * Повторный вызов с тем же номером поставит вторую задачу — звать его можно только после сверки (`job`, `findOutput`).
   */
  async submit(workflow: unknown, promptId?: string): Promise<string> {
    const res = await call(`${this.base}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: 'sepia', ...(promptId ? { prompt_id: promptId } : {}) }),
    })
    const j = (await res.json().catch(() => ({}))) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown }
    if (!res.ok || !j.prompt_id) {
      throw new ComfyError(`граф не принят: ${j.error?.message ?? res.status} ${j.node_errors ? JSON.stringify(j.node_errors).slice(0, 300) : ''}`, 'graph_rejected')
    }
    return j.prompt_id
  }

  /**
   * Что с задачей: один запрос `/api/jobs/{id}` — ComfyUI смотрит очередь, исполнение и историю разом, так что
   * задача не проскочит между двумя проверками. «Нет такой» — только ответ 404 с текстом «Job not found»: любой
   * другой ответ (404 от старой версии без этого пути, 500) — не «нет», а «не знаем», и это ошибка, а не absent.
   */
  async job(promptId: string): Promise<JobState> {
    const res = await call(`${this.base}/api/jobs/${promptId}`)
    const j = (await res.json().catch(() => ({}))) as { status?: string; error?: string }
    if (res.status === 404 && j.error === 'Job not found') return 'absent'
    if (!res.ok || !j.status) throw new ComfyError(`спросить задачу ${promptId}: ответ ${res.status}`)
    if (['pending', 'in_progress', 'completed', 'failed', 'cancelled'].includes(j.status)) return j.status as JobState
    throw new ComfyError(`ComfyUI назвал задачу неизвестным словом «${j.status}»`)
  }

  /**
   * Остановить СВОЮ задачу по номеру (шаг 4, правило 8). ComfyUI сам решает как: ждущую снимает из очереди, идущую
   * прерывает — и прерывает, только если она всё ещё та, что считается (проверка и прерывание под одним замком,
   * `interrupt_if_running`), поэтому в чужую задачу попасть нельзя. `/interrupt` и `/free` не зовём никогда.
   * true — остановка отправлена; false — задача уже закончилась или ComfyUI о ней не знает (не ошибка, вызов повторяем).
   */
  async cancel(promptId: string): Promise<boolean> {
    const res = await call(`${this.base}/api/jobs/${promptId}/cancel`, { method: 'POST' })
    const j = (await res.json().catch(() => ({}))) as { cancelled?: boolean }
    if (!res.ok || typeof j.cancelled !== 'boolean') throw new ComfyError(`остановить задачу ${promptId}: ответ ${res.status}`)
    return j.cancelled
  }

  /**
   * Лежит ли в output ComfyUI файл результата шага. ComfyUI не отдаёт список вложенных папок, а имя файла
   * предсказуемо: `<префикс>_<номер из пяти цифр>_.<расширение>`, номер растёт с каждым файлом префикса.
   * Спрашиваем HEAD по `/view` для первых `tries` номеров. Нашли — отдаём файл; нет — null.
   */
  async findOutput(prefix: string, exts: string[], tries: number): Promise<ComfyFile | null> {
    const slash = prefix.lastIndexOf('/')
    const subfolder = prefix.slice(0, slash)
    const base = prefix.slice(slash + 1)
    for (let k = 1; k <= tries; k++) {
      for (const ext of exts) {
        const f: ComfyFile = { filename: `${base}_${String(k).padStart(5, '0')}_.${ext}`, subfolder, type: 'output' }
        const res = await call(`${this.base}/view?${new URLSearchParams({ ...f })}`, { method: 'HEAD' })
        if (res.ok) return f
        if (res.status !== 404) throw new ComfyError(`проверить файл ${f.filename}: ответ ${res.status}`)
      }
    }
    return null
  }

  /**
   * Ждать, пока задача появится в истории ComfyUI. Задача там появляется, только когда закончилась.
   * `alive()` — не забрали ли у воркера аренду: тогда ждать нечего, выходим.
   * `stop()` — нажат ли «Стоп»: проверяется ПОСЛЕ истории, чтобы задача, которая уже досчиталась, отдала результат,
   * а не была «остановлена» впустую (гонка «стоп» и «готово», урок 04, п. 5).
   * `limitMs` — срок шага: сколько задаче можно СЧИТАТЬСЯ. Часы идут с момента, когда мы увидели её на карте
   * (`in_progress`), а не с отправки: ожидание за чужой задачей — не работа карты, и в срок оно не входит.
   */
  async wait(promptId: string, alive: () => boolean, stop?: () => boolean, limitMs?: number): Promise<ComfyOutcome> {
    let onCardSince: number | null = null
    for (let polls = 1; ; polls++) {
      if (!alive()) throw new ComfyError('аренду забрали, пока ждали ComfyUI')
      const res = await call(`${this.base}/history/${promptId}`)
      if (res.ok) {
        const all = (await res.json()) as Record<string, HistoryEntry>
        const entry = all[promptId]
        if (entry?.status?.completed || entry?.status?.status_str === 'error') return parse(entry)
      }
      if (stop?.()) throw new StopRequested(promptId)
      if (limitMs !== undefined) {
        if (onCardSince === null) { if ((await this.job(promptId)) === 'in_progress') onCardSince = Date.now() }
        else if (Date.now() - onCardSince > limitMs) throw new StepDeadline(promptId, limitMs)
      }
      // Раз в десять опросов проверяем, что задача вообще ещё есть: ComfyUI могли перезапустить, и ждать больше нечего.
      if (polls % 10 === 0 && (await this.job(promptId)) === 'absent') throw new ComfyJobLost(`задача ${promptId} пропала из очереди и истории ComfyUI`)
      await new Promise((r) => setTimeout(r, this.pollMs))
    }
  }

  /** Скачать готовый файл. Срок — на тишину, не на всё тело (см. callIdle). */
  async download(f: ComfyFile): Promise<Uint8Array> {
    const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type })
    return callIdle(`${this.base}/view?${q}`, {}, this.idleMs, async (res, touch) => {
      if (!res.ok) throw new ComfyError(`скачать ${f.filename}: ответ ${res.status}`)
      const chunks: Uint8Array[] = []
      let size = 0
      const reader = res.body!.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        touch()
        chunks.push(value)
        size += value.length
      }
      const out = new Uint8Array(size)
      let at = 0
      for (const c of chunks) { out.set(c, at); at += c.length }
      return out
    })
  }
}

/**
 * Не хватило памяти карты. PyTorch называет это `torch.OutOfMemoryError` (у старых — `torch.cuda.OutOfMemoryError`) и
 * пишет «out of memory» в тексте; ноды, которые ловят его сами и бросают своё, оставляют только текст.
 */
export function isOutOfMemory(type: string, message: string): boolean {
  return /OutOfMemory/i.test(type) || /out of memory|\bOOM\b/i.test(message)
}

interface HistoryEntry {
  status?: { status_str?: string; completed?: boolean; messages?: Array<[string, Record<string, unknown>]> }
  outputs?: Record<string, Record<string, unknown>>
}

function parse(entry: HistoryEntry): ComfyOutcome {
  const msgs = entry.status?.messages ?? []
  // Время карты — по отметкам ComfyUI, не по нашим часам: ожидание за чужой задачей — не работа карты.
  const at = (t: string) => Number(msgs.find(([n]) => n === t)?.[1]?.timestamp ?? NaN)
  if (entry.status?.status_str === 'error') {
    // Прервана — не «ошибка графа»: карта работала от начала до прерывания, и это время оплачено (урок 04, п. 1).
    if (msgs.some(([t]) => t === 'execution_interrupted')) {
      const worked = at('execution_interrupted') - at('execution_start')
      throw new ComfyInterrupted(Number.isFinite(worked) ? Math.max(0, worked / 1000) : 0)
    }
    // Упала сама. Карта работала от начала до ошибки — это время списывается, как у прерванной (шаг 6; до него шло 0).
    const err = msgs.find(([t]) => t === 'execution_error')?.[1]
    const text = String(err?.exception_message ?? 'ошибка исполнения').trim()
    const worked = at('execution_error') - at('execution_start')
    throw new ComfyError(`ComfyUI: ${text.slice(0, 300)}`, isOutOfMemory(String(err?.exception_type ?? ''), text) ? 'out_of_memory' : 'execution_error', Number.isFinite(worked) ? Math.max(0, worked / 1000) : 0)
  }
  const ms = at('execution_success') - at('execution_start')
  const files: ComfyFile[] = []
  const texts: ComfyText[] = []
  for (const [node, out] of Object.entries(entry.outputs ?? {})) {
    // Картинки лежат в images, видео у SaveVideo — тоже в images (с animated); gifs — у старых нод видео.
    for (const key of ['images', 'gifs', 'videos']) {
      for (const f of (out[key] as ComfyFile[] | undefined) ?? []) if (f.type === 'output') files.push(f)
    }
    // Текст — список строк под ключом text (ui.PreviewText в ComfyUI v0.46: `{"text": (value,)}`). Не строка — не текст.
    const said = out.text
    if (Array.isArray(said)) for (const t of said) if (typeof t === 'string') texts.push({ node, text: t })
  }
  return { files, texts, gpuSeconds: Number.isFinite(ms) ? Math.max(0, ms / 1000) : 0 }
}
