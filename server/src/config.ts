// Настройки из окружения. Значения по умолчанию — для запуска на этой машине без .env.
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Корень репозитория: server/src/config.ts → на два уровня выше папки src.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

export interface Config {
  port: number
  host: string // как задано: может быть списком через запятую
  hosts: string[] // адреса, на которых слушаем
  databaseUrl: string
  comfyUrl: string
  dataDir: string
  pipelinesDir: string
  webDist: string // собранный интерфейс; если index.html там нет — сервер отдаёт только API
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const host = env.HOST ?? '127.0.0.1' // только локально и тейлнет: в контракте нет ключей доступа
  return {
    port: Number(env.PORT ?? 8801),
    host,
    hosts: host.split(',').map((h) => h.trim()).filter(Boolean),
    databaseUrl: env.DATABASE_URL ?? 'postgres://sepia:sepia@127.0.0.1:55432/sepia',
    comfyUrl: env.COMFY_URL ?? 'http://127.0.0.1:8188',
    dataDir: env.DATA_DIR ?? join(repoRoot, 'data'),
    pipelinesDir: env.PIPELINES_DIR ?? join(repoRoot, 'pipelines'),
    webDist: env.WEB_DIST ?? join(repoRoot, 'web', 'dist'),
  }
}
