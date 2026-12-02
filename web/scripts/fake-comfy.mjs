// Подставной ComfyUI для проверки интерфейса вживую: отвечает так же, как настоящий на тех адресах, которые зовёт sepia.
// Запуск: node web/scripts/fake-comfy.mjs [порт] [мс на шаг]. Логика — как fakeComfyRun в server/test/execute.test.ts,
// только картинки разные (цвет от графа), чтобы результаты разных стилей и моделей различались глазами.
// /object_info строится из графов pipelines/*/workflow.api.json: каждая нода есть, а значения входов `*_name` — в списках.
import { createServer } from 'node:http'
import { readdirSync, readFileSync, existsSync } from 'node:fs'
import { deflateSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { createHash } from 'node:crypto'

const port = Number(process.argv[2] ?? 8191)
const stepMs = Number(process.argv[3] ?? 2500)
const root = fileURLToPath(new URL('../../pipelines/', import.meta.url))

const info = {}
for (const dir of readdirSync(root)) {
  const f = join(root, dir, 'workflow.api.json')
  if (!existsSync(f)) continue
  for (const node of Object.values(JSON.parse(readFileSync(f, 'utf8')))) {
    const def = (info[node.class_type] ??= { input: { required: {} } })
    for (const [k, v] of Object.entries(node.inputs)) {
      if (!/_name$/.test(k) || typeof v !== 'string') continue
      const list = (def.input.required[k] ??= [[]])[0]
      if (!list.includes(v)) list.push(v)
    }
  }
}

// PNG без библиотек: градиент из двух цветов, зависящих от хэша графа.
const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0 })
const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const chunk = (type, data) => { const t = Buffer.from(type); const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const c = Buffer.alloc(4); c.writeUInt32BE(crc(Buffer.concat([t, data]))); return Buffer.concat([len, t, data, c]) }
function png(seed, size = 384) {
  const h = createHash('md5').update(seed).digest()
  const a = [h[0], h[1], h[2]], b = [h[3], h[4], h[5]]
  const raw = Buffer.alloc((size * 3 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 3 + 1)] = 0
    for (let x = 0; x < size; x++) {
      const t = (x + y) / (2 * size), ring = Math.sin(Math.hypot(x - size / 2, y - size / 2) / (6 + h[6] % 10)) * 0.15
      for (let k = 0; k < 3; k++) raw[y * (size * 3 + 1) + 1 + x * 3 + k] = Math.max(0, Math.min(255, Math.round((a[k] * (1 - t) + b[k] * t) * (1 + ring))))
    }
  }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4); ihdr[8] = 8; ihdr[9] = 2
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))])
}

const prompts = new Map() // id → { prompt, at }
let n = 0
createServer(async (req, res) => {
  const chunks = []
  for await (const c of req) chunks.push(c)
  const body = Buffer.concat(chunks)
  const url = new URL(req.url, 'http://x')
  const json = (code, v) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
  const running = [...prompts.values()].filter((p) => Date.now() < p.at).length
  if (url.pathname === '/system_stats') return json(200, { devices: [{ name: 'Fake RTX (подставной ComfyUI)', vram_total: 16 * 1024 ** 3, vram_free: (running ? 3 : 14) * 1024 ** 3 }] })
  if (url.pathname === '/queue') return json(200, { queue_running: running ? [[0]] : [], queue_pending: [] })
  if (url.pathname === '/object_info') return json(200, info)
  if (url.pathname === '/upload/image') {
    const name = /filename="([^"]+)"/.exec(body.toString('latin1'))?.[1] ?? 'x.png'
    return json(200, { name, subfolder: 'sepia', type: 'input' })
  }
  if (url.pathname === '/prompt') {
    const id = `p${++n}`
    prompts.set(id, { prompt: JSON.parse(body.toString()).prompt, at: Date.now() + stepMs })
    console.log(`prompt ${id}`)
    return json(200, { prompt_id: id })
  }
  if (url.pathname.startsWith('/history/')) {
    const id = url.pathname.slice(9)
    const p = prompts.get(id)
    if (!p || Date.now() < p.at) return json(200, {})
    const prefix = Object.values(p.prompt).find((x) => x.inputs?.filename_prefix)?.inputs.filename_prefix
    const outNode = Object.entries(p.prompt).find(([, x]) => x.inputs?.filename_prefix)?.[0] ?? '4'
    return json(200, { [id]: {
      status: { status_str: 'success', completed: true, messages: [['execution_start', { timestamp: p.at - stepMs }], ['execution_success', { timestamp: p.at }]] },
      outputs: { [outNode]: { images: [{ filename: `${id}.png`, subfolder: prefix, type: 'output' }] } },
    } })
  }
  if (url.pathname === '/view') {
    const id = (url.searchParams.get('filename') ?? '').replace(/\.png$/, '')
    res.writeHead(200, { 'content-type': 'image/png' })
    return res.end(png(JSON.stringify(prompts.get(id)?.prompt ?? id)))
  }
  json(404, {})
}).listen(port, '127.0.0.1', () => console.log(`подставной ComfyUI на ${port}, шаг ${stepMs} мс`))
