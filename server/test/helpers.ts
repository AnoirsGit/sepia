// Общее для тестов: подставной ComfyUI и сборка приложения без базы.
import { createServer } from 'node:http'
import type { Server } from 'node:http'
import { mkdtemp } from 'node:fs/promises'
import { existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  const config = loadConfig({ SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(dataDir, 'web-dist'), ...overrides })
  const catalog = await loadPipelines(config.pipelinesDir)
  return { app: buildApp({ config, catalog, pool: null }), config, dataDir }
}
