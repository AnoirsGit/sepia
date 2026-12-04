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
 */
export async function fakeComfyRun(opts: { ms?: number; fail?: boolean } = {}) {
  const prompts: Array<{ id: string; prompt: any }> = []
  const queued = new Map<string, { at: number; tick: number; prompt: any; fail: boolean }>() // в очереди или считается
  const history = new Map<string, any>() // закончено; стирается restart()
  const disk = new Set<string>() // «subfolder/filename» в output; перезапуск не стирает
  const flags = { dropResponse: 0, ms: opts.ms ?? 30, needTicks: 0, failNext: 0 } // failNext — сколько следующих задач упадут с ошибкой исполнения
  let ticks = 0
  const bad = { on: false } // отдавать вместо PNG мусор: файл дописан не до конца
  let n = 0
  const settle = () => {
    for (const [id, q] of [...queued]) {
      if (Date.now() < q.at || ticks - q.tick < flags.needTicks) continue
      queued.delete(id)
      const [saveId, save] = Object.entries<any>(q.prompt).find(([, x]) => x.class_type === 'SaveImage')! // у пайплайнов номер ноды «Save» разный
      const prefix: string = save.inputs.filename_prefix
      const subfolder = prefix.slice(0, prefix.lastIndexOf('/'))
      const filename = `${prefix.slice(prefix.lastIndexOf('/') + 1)}_00001_.png`
      const failed = opts.fail || q.fail
      const status = failed
        ? { status_str: 'error', completed: false, messages: [['execution_error', { exception_message: 'нет памяти карты' }]] }
        : { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: q.at - 2500 }], ['execution_success', { timestamp: q.at }]] }
      if (!failed) disk.add(`${subfolder}/${filename}`)
      history.set(id, { status, outputs: { [saveId]: { images: [{ filename, subfolder, type: 'output' }] } } })
    }
  }
  const server: Server = createServer(async (req, res) => {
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
      return json(200, { name, subfolder: 'sepia', type: 'input' })
    }
    if (url.pathname === '/prompt') {
      const parsed = JSON.parse(body.toString())
      const id: string = parsed.prompt_id ?? `p${++n}`
      prompts.push({ id, prompt: parsed.prompt }) // одинаковый id — вторая запись: ComfyUI дубль не отсекает
      queued.set(id, { at: Date.now() + flags.ms, tick: ticks, prompt: parsed.prompt, fail: flags.failNext > 0 && flags.failNext-- > 0 })
      if (flags.dropResponse > 0) { flags.dropResponse--; return req.socket.destroy() } // принял, а ответ не дошёл
      return json(200, { prompt_id: id })
    }
    if (url.pathname.startsWith('/api/jobs/')) {
      const id = url.pathname.slice(10)
      const h = history.get(id)
      if (h) return json(200, { id, status: h.status.status_str === 'error' ? 'failed' : 'completed' })
      const q = queued.get(id)
      if (q) return json(200, { id, status: 'pending' })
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
      return res.end(req.method === 'HEAD' ? undefined : bad.on ? Buffer.from('обрыв') : PNG)
    }
    json(404, {})
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}`
  return {
    url, prompts, disk, flags,
    /** Ещё одна «жизнь воркера» прошла (см. needTicks). */
    tick: () => { ticks++ },
    set corrupt(v: boolean) { bad.on = v },
    /** Перезапуск ComfyUI: очередь и история пропали, файлы на диске остались. */
    restart: () => { settle(); queued.clear(); history.clear() },
    close: () => new Promise<void>((r) => server.close(() => r())),
  }
}
