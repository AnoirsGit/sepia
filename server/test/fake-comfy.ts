// Подставной ComfyUI для тестов исполнителя (шаги 1б–3). Живёт в процессе теста, поэтому переживает смерть воркера —
// как настоящий ComfyUI, которому всё равно, что у sepia упало.
import { createServer, type Server } from 'node:http'
import { imageSize } from '../src/imagesize.ts'
import { grayPng } from './helpers.ts'

// Картинка 1×1 PNG: чтобы размер результата читался по-настоящему.
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

/**
 * Честный результат апскейла (шаг 13в): серый PNG вчетверо больше входа, с мелкими деталями, которых во входе нет.
 * Подделка отдаёт его по умолчанию: проверка выхода отвергла бы картинку 1×1 на месте увеличенной — и была бы права.
 * Вход не известен (лёг ссылкой через COMFY_INPUT_DIR) — считаем его 1×1, как PNG тестов.
 */
export function upscaledPng(input?: Uint8Array | null): Buffer {
  const s = input ? imageSize(input) : null
  const w = (s?.width ?? 1) * 4
  return grayPng(w, (s?.height ?? 1) * 4, (x, y) => 60 + (130 * x) / w + ((x + y) % 2 ? 30 : -30)) // плавный переход плюс мелкая шахматка
}

/** Байты файла из тела multipart-загрузки: между заголовками части и последней границей. */
export function uploadedBytes(body: Buffer): Buffer {
  return body.subarray(body.indexOf('\r\n\r\n', body.indexOf('filename="')) + 4, body.lastIndexOf('\r\n--'))
}

/**
 * Подставной ComfyUI: принимает файлы и графы, «считает» каждый граф за `ms`, отдаёт PNG.
 * Как настоящий (server.py v0.46): берёт `prompt_id` от клиента, но дубль по номеру НЕ отсекает — ставит вторую задачу;
 * отвечает на `/api/jobs/{id}`, `/history/{id}`, `/view` (HEAD и GET); файл результата лежит на «диске» и переживает
 * `restart()`, а очередь и история — нет. `dropResponse` — принять задачу и оборвать соединение (ответ потерян).
 * `needTicks` — задача готова не раньше, чем тест `needTicks` раз вызвал `tick()`: так тест с убийствами воркера сам
 * решает, сколько жизней воркера длится одна задача, и не зависит от скорости машины.
 * Шаг 4: `POST /api/jobs/{id}/cancel` как у настоящего — ждущую задачу снимает из очереди (о ней больше никто не знает),
 * идущую прерывает (в истории — `execution_interrupted` с отметкой времени), на законченную и незнакомую отвечает
 * `{cancelled:false}`. `foreign(ms)` — чужая задача, которая занимает карту: наши встают за ней и ждут. `cancelMode`:
 * `ignore` — принять «стоп» и не остановить, `drop` — оборвать соединение. В `forbidden` копится всё, что звать нельзя.
 * Шаг 6: `uploadLimit` — файл больше стольких байт загрузка отвергает ответом 413, как настоящий с `--max-upload-size`;
 * `uploads` — имена принятых файлов. `failWith` — с чем падает задача (`exception_type`, `exception_message`); в истории
 * упавшей задачи, как у настоящего, есть отметки начала и ошибки — по ним видно, сколько карта отработала.
 * Шаг 13в: `output(prompt)` — что лежит в файле готовой задачи (по графу видно сид и префикс). По умолчанию картинка —
 * честный апскейл загруженного входа (`upscaledPng`); граф с `SaveVideo` даёт `.mp4`, как настоящий. Так подделка отдаёт
 * чёрную картинку, пустой файл или видео короче входа.
 */
export async function fakeComfyRun(opts: { ms?: number; fail?: boolean } = {}) {
  const prompts: Array<{ id: string; prompt: any }> = []
  const queued = new Map<string, { startAt: number; at: number; tick: number; prompt: any; fail: boolean }>() // в очереди (до startAt) или считается
  const history = new Map<string, any>() // закончено; стирается restart()
  const disk = new Set<string>() // «subfolder/filename» в output; перезапуск не стирает
  const contents = new Map<string, Buffer>() // что лежит в файле на «диске» (шаг 13в); нет записи — PNG 1×1
  const flags = { dropResponse: 0, ms: opts.ms ?? 30, needTicks: 0, failNext: 0, cancelMode: 'ok' as 'ok' | 'ignore' | 'drop', gpuMs: 2500, uploadLimit: 0, rejectEarly: false, failWith: { exception_message: 'нет памяти карты' } as Record<string, string> } // gpuMs — сколько «карта считала» по отметкам в истории // failNext — сколько следующих задач упадут с ошибкой исполнения
  const cancels: string[] = [] // номера задач, которые просили остановить
  const uploads: string[] = [] // имена файлов, которые загрузка приняла
  const received = new Map<string, Buffer>() // «sepia/имя» → байты загруженного файла: из них честный результат по умолчанию
  const forbidden: string[] = [] // вызовы, которые задевают чужое: /interrupt, /free, правка очереди
  let busyUntil = 0 // до этого времени карту держит чужая задача
  let ticks = 0
  const bad = { on: false } // отдавать вместо PNG мусор: файл дописан не до конца
  let output: ((prompt: any) => Buffer) | null = null // содержимое файла готовой задачи по её графу (шаг 13в)
  let n = 0
  const settle = () => {
    for (const [id, q] of [...queued]) {
      if (Date.now() < q.at || ticks - q.tick < flags.needTicks) continue
      queued.delete(id)
      const found = Object.entries<any>(q.prompt).find(([, x]) => x.class_type === 'SaveImage' || x.class_type === 'SaveVideo') // у пайплайнов номер ноды «Save» разный
      if (!found) { history.set(id, { status: { status_str: 'success', completed: true, messages: [] }, outputs: {} }); continue } // чужая задача: файлов sepia не даёт
      const [saveId, save] = found
      const prefix: string = save.inputs.filename_prefix
      const subfolder = prefix.slice(0, prefix.lastIndexOf('/'))
      const filename = `${prefix.slice(prefix.lastIndexOf('/') + 1)}_00001_.${save.class_type === 'SaveVideo' ? 'mp4' : 'png'}`
      const failed = opts.fail || q.fail
      const status = failed
        ? { status_str: 'error', completed: false, messages: [['execution_start', { timestamp: q.at - flags.gpuMs }], ['execution_error', { ...flags.failWith, timestamp: q.at }]] }
        : { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: q.at - flags.gpuMs }], ['execution_success', { timestamp: q.at }]] }
      if (!failed) {
        disk.add(`${subfolder}/${filename}`)
        const load = Object.values<any>(q.prompt).find((x) => x.class_type === 'LoadImage')
        if (output) contents.set(`${subfolder}/${filename}`, output(q.prompt))
        else if (save.class_type === 'SaveImage') contents.set(`${subfolder}/${filename}`, upscaledPng(load ? received.get(load.inputs.image) : null))
      }
      history.set(id, { status, outputs: { [saveId]: { images: [{ filename, subfolder, type: 'output' }] } } })
    }
  }
  const server: Server = createServer(async (req, res) => {
    // Шаг 6б, rejectEarly: как aiohttp с --max-upload-size — 413 сразу по заголовку, тело не читается и не сливается.
    if (flags.rejectEarly && req.url === '/upload/image') { res.writeHead(413); return void res.end() }
    const chunks: Buffer[] = []
    try {
      for await (const c of req) chunks.push(c as Buffer)
    } catch {
      return // клиента убили посреди запроса (kill -9 воркера): запрос не дошёл целиком — как будто его не было
    }
    const body = Buffer.concat(chunks)
    const url = new URL(req.url!, 'http://x')
    const json = (code: number, v: unknown) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
    settle()
    if (url.pathname === '/system_stats') return json(200, { devices: [] }) // воркер без gate спрашивает готовность напрямую
    if (url.pathname === '/upload/image') {
      const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png'
      if (flags.uploadLimit && body.length > flags.uploadLimit) { res.writeHead(413); return res.end() } // aiohttp: Request Entity Too Large
      uploads.push(name)
      received.set(`sepia/${name}`, uploadedBytes(body))
      return json(200, { name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      const parsed = JSON.parse(body.toString())
      const id: string = parsed.prompt_id ?? `p${++n}`
      prompts.push({ id, prompt: parsed.prompt }) // одинаковый id — вторая запись: ComfyUI дубль не отсекает
      const startAt = Math.max(Date.now(), busyUntil) // карта занята чужой задачей — наша ждёт в очереди
      queued.set(id, { startAt, at: startAt + flags.ms, tick: ticks, prompt: parsed.prompt, fail: flags.failNext > 0 && flags.failNext-- > 0 })
      if (flags.dropResponse > 0) { flags.dropResponse--; return req.socket.destroy() } // принял, а ответ не дошёл
      return json(200, { prompt_id: id })
    }
    if (['/interrupt', '/free', '/queue', '/api/jobs/cancel'].includes(url.pathname) && req.method === 'POST') { forbidden.push(url.pathname); return json(200, {}) }
    if (url.pathname.startsWith('/api/jobs/') && url.pathname.endsWith('/cancel') && req.method === 'POST') {
      const id = decodeURIComponent(url.pathname.slice(10, -7))
      cancels.push(id)
      if (flags.cancelMode === 'drop') return req.socket.destroy()
      const q = queued.get(id)
      if (!q) return json(200, { cancelled: false }) // закончена или незнакома — не ошибка
      if (flags.cancelMode === 'ignore') return json(200, { cancelled: true }) // «принял», а задача идёт дальше
      queued.delete(id)
      // Ждала в очереди — просто снята (в истории её нет); считалась — прервана, время работы видно по отметкам.
      if (Date.now() >= q.startAt) history.set(id, { status: { status_str: 'error', completed: false, messages: [['execution_start', { timestamp: q.startAt }], ['execution_interrupted', { timestamp: Date.now() }]] }, outputs: {} })
      return json(200, { cancelled: true })
    }
    if (url.pathname.startsWith('/api/jobs/')) {
      const id = url.pathname.slice(10)
      const h = history.get(id)
      if (h) return json(200, { id, status: h.status.status_str !== 'error' ? 'completed' : h.status.messages.some((m: [string]) => m[0] === 'execution_interrupted') ? 'cancelled' : 'failed' })
      const q = queued.get(id)
      if (q) return json(200, { id, status: Date.now() < q.startAt ? 'pending' : 'in_progress' })
      return json(404, { error: 'Job not found' })
    }
    if (url.pathname.startsWith('/history/')) {
      const id = url.pathname.slice(9)
      return json(200, history.has(id) ? { [id]: history.get(id) } : {}) // ещё считается или забыта — в истории нет
    }
    if (url.pathname === '/view') {
      const key = `${url.searchParams.get('subfolder')}/${url.searchParams.get('filename')}`
      if (!disk.has(key)) { res.writeHead(404); return res.end() }
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(req.method === 'HEAD' ? undefined : bad.on ? Buffer.from('обрыв') : contents.get(key) ?? PNG)
    }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url, prompts, disk, flags, cancels, forbidden, uploads,
    /** Чужая задача (владельца или другого агента) занимает карту на `ms`. Возвращает её номер. */
    foreign: (ms: number) => { const id = `чужая-${++n}`; busyUntil = Date.now() + ms; queued.set(id, { startAt: Date.now(), at: busyUntil, tick: ticks, prompt: {}, fail: false }); return id },
    /** Что с задачей: как ответил бы `/api/jobs/{id}`. */
    state: (id: string) => { settle(); const h = history.get(id); return h ? (h.status.status_str !== 'error' ? 'completed' : 'stopped') : queued.has(id) ? (Date.now() < queued.get(id)!.startAt ? 'pending' : 'in_progress') : 'absent' },
    /** Ещё одна «жизнь воркера» прошла (см. needTicks). */
    tick: () => { ticks++ },
    set corrupt(v: boolean) { bad.on = v },
    /** Что отдаёт готовая задача: функция от её графа (шаг 13в). null — PNG 1×1, как раньше. */
    set output(f: ((prompt: any) => Buffer) | null) { output = f },
    /** Перезапуск ComfyUI: очередь и история пропали, файлы на диске остались. */
    restart: () => { settle(); queued.clear(); history.clear() },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}
