// Провайдер «настоящий ComfyUI»: загрузить файл, поставить граф, дождаться, забрать результат.
//
// Шаг 1б — нарочно наивно: `submit` каждый раз ставит НОВУЮ задачу, своего номера (prompt_id) не передаёт,
// перед отправкой ничего не спрашивает. Если воркер умрёт между «поставил» и «записал готово», следующий
// воркер поставит ту же картинку ещё раз — карта посчитает дважды. Это и надо увидеть своими глазами;
// чинится на шаге 2 (ключ шага → prompt_id, сверка перед отправкой).
//
// Чужие задачи в очереди ComfyUI не трогаем: ни /interrupt, ни /free, ни удаления (контракт, правило 8).

export interface ComfyFile {
  filename: string
  subfolder: string
  type: string // output | temp | input
}

export interface ComfyOutcome {
  files: ComfyFile[]
  gpuSeconds: number // по отметкам самого ComfyUI: от начала до конца исполнения, без ожидания в очереди
}

export class ComfyError extends Error {}

export class ComfyClient {
  private readonly base: string
  private readonly pollMs: number
  constructor(base: string, pollMs = 500) {
    this.base = base
    this.pollMs = pollMs
  }

  /** Положить файл в папку input/sepia ComfyUI. Возвращает имя, которое подставляется в ноду загрузки. */
  async upload(bytes: Uint8Array, name: string): Promise<string> {
    const form = new FormData()
    form.append('image', new Blob([bytes as Uint8Array<ArrayBuffer>]), name)
    form.append('subfolder', 'sepia') // наши входы — в своей подпапке, не вперемешку с файлами владельца
    form.append('overwrite', 'true') // без него ComfyUI переименует занятое имя в «имя (1).png»
    const res = await fetch(`${this.base}/upload/image`, { method: 'POST', body: form })
    if (!res.ok) throw new ComfyError(`загрузка файла: ответ ${res.status}`)
    const j = (await res.json()) as { name: string; subfolder?: string }
    return j.subfolder ? `${j.subfolder}/${j.name}` : j.name
  }

  /** Поставить граф в очередь ComfyUI. Возвращает номер задачи, который выдал сам ComfyUI. */
  async submit(workflow: unknown): Promise<string> {
    const res = await fetch(`${this.base}/prompt`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: workflow, client_id: 'sepia' }),
    })
    const j = (await res.json().catch(() => ({}))) as { prompt_id?: string; error?: { message?: string }; node_errors?: unknown }
    if (!res.ok || !j.prompt_id) {
      throw new ComfyError(`граф не принят: ${j.error?.message ?? res.status} ${j.node_errors ? JSON.stringify(j.node_errors).slice(0, 300) : ''}`)
    }
    return j.prompt_id
  }

  /**
   * Ждать, пока задача появится в истории ComfyUI. Задача там появляется, только когда закончилась.
   * `alive()` — не забрали ли у воркера аренду: тогда ждать нечего, выходим.
   */
  async wait(promptId: string, alive: () => boolean): Promise<ComfyOutcome> {
    for (;;) {
      if (!alive()) throw new ComfyError('аренду забрали, пока ждали ComfyUI')
      const res = await fetch(`${this.base}/history/${promptId}`)
      if (res.ok) {
        const all = (await res.json()) as Record<string, HistoryEntry>
        const entry = all[promptId]
        if (entry?.status?.completed || entry?.status?.status_str === 'error') return parse(entry)
      }
      await new Promise((r) => setTimeout(r, this.pollMs))
    }
  }

  /** Скачать готовый файл. */
  async download(f: ComfyFile): Promise<Uint8Array> {
    const q = new URLSearchParams({ filename: f.filename, subfolder: f.subfolder, type: f.type })
    const res = await fetch(`${this.base}/view?${q}`)
    if (!res.ok) throw new ComfyError(`скачать ${f.filename}: ответ ${res.status}`)
    return new Uint8Array(await res.arrayBuffer())
  }
}

interface HistoryEntry {
  status?: { status_str?: string; completed?: boolean; messages?: Array<[string, Record<string, unknown>]> }
  outputs?: Record<string, Record<string, unknown>>
}

function parse(entry: HistoryEntry): ComfyOutcome {
  const msgs = entry.status?.messages ?? []
  if (entry.status?.status_str === 'error') {
    const err = msgs.find(([t]) => t === 'execution_error')?.[1]
    throw new ComfyError(`ComfyUI: ${String(err?.exception_message ?? 'ошибка исполнения').trim().slice(0, 300)}`)
  }
  // Время карты — по отметкам ComfyUI, не по нашим часам: ожидание за чужой задачей — не работа карты.
  const at = (t: string) => Number(msgs.find(([n]) => n === t)?.[1]?.timestamp ?? NaN)
  const ms = at('execution_success') - at('execution_start')
  const files: ComfyFile[] = []
  for (const out of Object.values(entry.outputs ?? {})) {
    // Картинки лежат в images, видео у SaveVideo — тоже в images (с animated); gifs — у старых нод видео.
    for (const key of ['images', 'gifs', 'videos']) {
      for (const f of (out[key] as ComfyFile[] | undefined) ?? []) if (f.type === 'output') files.push(f)
    }
  }
  return { files, gpuSeconds: Number.isFinite(ms) ? Math.max(0, ms / 1000) : 0 }
}
