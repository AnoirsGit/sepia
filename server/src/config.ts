// Настройки из окружения. Значения по умолчанию — для запуска на этой машине без .env.
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

// Корень репозитория: server/src/config.ts → на два уровня выше папки src.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

export interface Config {
  port: number
  host: string
  databaseUrl: string
  comfyUrl: string
  dataDir: string
  pipelinesDir: string
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  return {
    port: Number(env.PORT ?? 8801),
    host: env.HOST ?? '127.0.0.1', // только локально: в контракте нет ключей доступа
    databaseUrl: env.DATABASE_URL ?? 'postgres://sepia:sepia@127.0.0.1:55432/sepia',
    comfyUrl: env.COMFY_URL ?? 'http://127.0.0.1:8188',
    dataDir: env.DATA_DIR ?? join(repoRoot, 'data'),
    pipelinesDir: env.PIPELINES_DIR ?? join(repoRoot, 'pipelines'),
  }
}
