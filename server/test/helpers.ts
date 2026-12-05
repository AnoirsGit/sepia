// Общее для тестов: подставной ComfyUI и сборка приложения без базы.
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'

export const repoPipelines = new URL('../../pipelines', import.meta.url).pathname
/** Сколько пайплайнов в репозитории — по папкам с pipeline.json, чтобы новый пайплайн не ломал тесты. */
export const repoPipelineCount = readdirSync(repoPipelines, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(repoPipelines, d.name, 'pipeline.json'))).length

/** Подставной ComfyUI: отдаёт заранее заданные ответы на три GET и запоминает все запросы. */
export async function fakeComfy(objectInfo: Record<string, unknown> = {}) {
  const seen: string[] = []
  const server: Server = createServer((req, res) => {
    seen.push(`${req.method} ${req.url}`)
    const answers: Record<string, unknown> = {
      '/system_stats': { devices: [{ name: 'Fake GPU', vram_total: 16 * 1024 * 1024 * 1024, vram_free: 8 * 1024 * 1024 * 1024 }] },
      '/queue': { queue_running: [[0]], queue_pending: [[1], [2]] },
      '/object_info': objectInfo,
    }
    const body = answers[req.url ?? '']
    res.writeHead(body ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(body ?? {}))
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  const port = (server.address() as { port: number }).port
  return { url: `http://127.0.0.1:${port}`, seen, close: () => new Promise<void>((r) => server.close(() => r())) }
}

export async function testApp(overrides: Record<string, string> = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-test-'))
  // WEB_DIST по умолчанию — пустая папка теста: иначе итог зависел бы от того, собран ли интерфейс в репозитории.
  // Апскейлеры теперь берутся с диска (kind «upscale»): тесту нужна своя папка models/, а не диск владельца.
  const modelsRoot = join(dataDir, 'models')
  await mkdir(join(modelsRoot, 'upscale_models'), { recursive: true })
  for (const f of ['4x-UltraSharp.pth', '4x_NMKD-Siax_200k.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth', 'RealESRGAN_x2plus.pth']) await writeFile(join(modelsRoot, 'upscale_models', f), 'x')
  const config = loadConfig({ MODELS_ROOT: modelsRoot, SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(dataDir, 'web-dist'), ...overrides })
  const catalog = await loadPipelines(config.pipelinesDir)
  return { app: buildApp({ config, catalog, pool: null }), config, dataDir }
}

function pngChunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8)
  head.writeUInt32BE(data.length, 0)
  head.write(type, 4, 'latin1')
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0)
  return Buffer.concat([head, data, crc])
}

/** Настоящий целый PNG w×h (серый, 8 бит): с шага 6б загрузка и входы `fs:` проверяют картинку целиком, подделок из пары байт больше нет. */
export function wholePng(w = 64, h = 64): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8
  const raw = Buffer.alloc((w + 1) * h)
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7) & 255 // не сжимается в ноль, чтобы файл был заметным
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), pngChunk('IHDR', ihdr), pngChunk('IDAT', deflateSync(raw)), pngChunk('IEND', Buffer.alloc(0))])
}
