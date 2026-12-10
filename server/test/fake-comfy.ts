// Подставной ComfyUI для тестов исполнителя (шаги 1б–3). Живёт в процессе теста, поэтому переживает смерть воркера —
// как настоящий ComfyUI, которому всё равно, что у sepia упало.
import { createServer, type Server } from 'node:http'

// Картинка 1×1 PNG: чтобы размер результата читался по-настоящему.
export const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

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
 * Шаг 13з: `rejectGraph` — столько следующих графов ComfyUI не примет (400 и `node_errors`, как при проверке графа),
 * `rejected` — сколько графов отвергнуто; `interruptNext` — столько следующих задач прервёт «кто-то другой» (в истории
 * `execution_interrupted`); `failView` — столько следующих скачиваний результата ответят 500 (служебный вызов сбоит,
 * а файл лежит).
 */
export async function fakeComfyRun(opts: { ms?: number; fail?: boolean } = {}) {
  const prompts: Array<{ id: string; prompt: any }> = []
  const queued = new Map<string, { startAt: number; at: number; tick: number; prompt: any; fail: boolean; interrupt?: boolean }>() // в очереди (до startAt) или считается
  const history = new Map<string, any>() // закончено; стирается restart()
  const disk = new Set<string>() // «subfolder/filename» в output; перезапуск не стирает
  const flags = { dropResponse: 0, ms: opts.ms ?? 30, needTicks: 0, failNext: 0, cancelMode: 'ok' as 'ok' | 'ignore' | 'drop', gpuMs: 2500, uploadLimit: 0, rejectEarly: false, rejectGraph: 0, interruptNext: 0, failView: 0, failWith: { exception_message: 'нет памяти карты' } as Record<string, string> } // gpuMs — сколько «карта считала» по отметкам в истории // failNext — сколько следующих задач упадут с ошибкой исполнения
  const cancels: string[] = [] // номера задач, которые просили остановить
  const uploads: string[] = [] // имена файлов, которые загрузка приняла
  const counts = { rejected: 0 } // графы, которые ComfyUI не принял (rejectGraph)
  const forbidden: string[] = [] // вызовы, которые задевают чужое: /interrupt, /free, правка очереди
  let busyUntil = 0 // до этого времени карту держит чужая задача
  let ticks = 0
  const bad = { on: false } // отдавать вместо PNG мусор: файл дописан не до конца
  let n = 0
  const settle = () => {
    for (const [id, q] of [...queued]) {
      if (Date.now() < q.at || ticks - q.tick < flags.needTicks) continue
      queued.delete(id)
      const found = Object.entries<any>(q.prompt).find(([, x]) => x.class_type === 'SaveImage') // у пайплайнов номер ноды «Save» разный
      if (!found) { history.set(id, { status: { status_str: 'success', completed: true, messages: [] }, outputs: {} }); continue } // чужая задача: файлов sepia не даёт
      const [saveId, save] = found
      const prefix: string = save.inputs.filename_prefix
      const subfolder = prefix.slice(0, prefix.lastIndexOf('/'))
      const filename = `${prefix.slice(prefix.lastIndexOf('/') + 1)}_00001_.png`
      if (q.interrupt) { // прервал не sepia (руками в ComfyUI): файла нет, в истории — прерывание с отметками
        history.set(id, { status: { status_str: 'error', completed: false, messages: [['execution_start', { timestamp: q.at - flags.gpuMs }], ['execution_interrupted', { timestamp: q.at }]] }, outputs: {} })
        continue
      }
      const failed = opts.fail || q.fail
      const status = failed
        ? { status_str: 'error', completed: false, messages: [['execution_start', { timestamp: q.at - flags.gpuMs }], ['execution_error', { ...flags.failWith, timestamp: q.at }]] }
        : { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: q.at - flags.gpuMs }], ['execution_success', { timestamp: q.at }]] }
      if (!failed) disk.add(`${subfolder}/${filename}`)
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
      return json(200, { name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      const parsed = JSON.parse(body.toString())
      if (flags.rejectGraph > 0) { // проверка графа не прошла: задачи нет, ComfyUI отвечает 400 с ошибками нод
        flags.rejectGraph--
        counts.rejected++
        return json(400, { error: { type: 'prompt_outputs_failed_validation', message: 'Prompt outputs failed validation' }, node_errors: { '2': { errors: [{ message: 'Value not in list' }] } } })
      }
      const id: string = parsed.prompt_id ?? `p${++n}`
      prompts.push({ id, prompt: parsed.prompt }) // одинаковый id — вторая запись: ComfyUI дубль не отсекает
      const startAt = Math.max(Date.now(), busyUntil) // карта занята чужой задачей — наша ждёт в очереди
      queued.set(id, { startAt, at: startAt + flags.ms, tick: ticks, prompt: parsed.prompt, fail: flags.failNext > 0 && flags.failNext-- > 0, interrupt: flags.interruptNext > 0 && flags.interruptNext-- > 0 })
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
      if (req.method === 'GET' && flags.failView > 0) { flags.failView--; res.writeHead(500); return res.end() } // файл есть, а отдать не вышло
      res.writeHead(200, { 'content-type': 'image/png' })
      return res.end(req.method === 'HEAD' ? undefined : bad.on ? Buffer.from('обрыв') : PNG)
    }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url, prompts, disk, flags, cancels, forbidden, uploads, counts,
    /** Чужая задача (владельца или другого агента) занимает карту на `ms`. Возвращает её номер. */
    foreign: (ms: number) => { const id = `чужая-${++n}`; busyUntil = Date.now() + ms; queued.set(id, { startAt: Date.now(), at: busyUntil, tick: ticks, prompt: {}, fail: false }); return id },
    /** Что с задачей: как ответил бы `/api/jobs/{id}`. */
    state: (id: string) => { settle(); const h = history.get(id); return h ? (h.status.status_str !== 'error' ? 'completed' : 'stopped') : queued.has(id) ? (Date.now() < queued.get(id)!.startAt ? 'pending' : 'in_progress') : 'absent' },
    /** Ещё одна «жизнь воркера» прошла (см. needTicks). */
    tick: () => { ticks++ },
    set corrupt(v: boolean) { bad.on = v },
    /** Перезапуск ComfyUI: очередь и история пропали, файлы на диске остались. */
    restart: () => { settle(); queued.clear(); history.clear() },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}
