// Настройки из окружения. Значения по умолчанию — для запуска на этой машине без .env.
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { loadRoots, type Root } from './roots.ts'

// Корень репозитория: server/src/config.ts → на два уровня выше папки src.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

/** `~` или `~/папка` в начале — домашняя папка. */
export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p
}

export interface Config {
  port: number
  host: string // как задано: может быть списком через запятую
  hosts: string[] // адреса, на которых слушаем
  databaseUrl: string
  comfyUrl: string
  dataDir: string
  pipelinesDir: string
  minePipelinesDir: string // свои пайплайны (ops/import-workflow.mjs), вне git; побеждают встроенные с тем же id
  familiesFile: string // ручной выбор семейства LoRA и моделей (свой файл sepia, не папка ComfyUI)
  modelsRoot: string // models/ у ComfyUI (только чтение): diffusion_models, unet, text_encoders, clip, vae
  loraRoot: string // папка LoRA у ComfyUI; `~` раскрыт
  outputRoot: string // куда кладём результаты: путь корня `outputs`; `~` в начале раскрыт
  roots: Root[] // корни из roots.json (шаг 1г); пути абсолютные, наружу по API не отдаются
  webDist: string // собранный интерфейс; если index.html там нет — сервер отдаёт только API
  leaseSeconds: number // сколько живёт аренда прогона без пульса воркера
  defaultBudget: number // секунд карты на прогон, если в запросе не сказано (проверяется с шага 5)
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const host = env.HOST ?? '127.0.0.1' // только локально и тейлнет: в контракте нет ключей доступа
  const dataDir = env.DATA_DIR ?? join(repoRoot, 'data')
  // Корень `outputs` — OUTPUT_ROOT, пока roots.json не назвал его иначе. Плохой корень (`~`, `/`) — ошибка старта.
  const roots = loadRoots(env, expandHome(env.OUTPUT_ROOT ?? join(dataDir, 'outputs')))
  return {
    roots,
    port: Number(env.PORT ?? 8801),
    host,
    hosts: host.split(',').map((h) => h.trim()).filter(Boolean),
    databaseUrl: env.DATABASE_URL ?? 'postgres://sepia:sepia@127.0.0.1:55432/sepia',
    comfyUrl: env.COMFY_URL ?? 'http://127.0.0.1:8188',
    dataDir,
    familiesFile: expandHome(env.LORA_FAMILIES_FILE ?? join(dataDir, 'lora-families.json')),
    modelsRoot: expandHome(env.MODELS_ROOT ?? '~/Desktop/ComfyUI/models'),
    loraRoot: expandHome(env.LORA_ROOT ?? '~/Desktop/ComfyUI/models/loras'),
    outputRoot: roots.find((r) => r.id === 'outputs')!.path,
    pipelinesDir: env.PIPELINES_DIR ?? join(repoRoot, 'pipelines'),
    minePipelinesDir: expandHome(env.MINE_PIPELINES_DIR ?? join(dataDir, 'pipelines')),
    webDist: env.WEB_DIST ?? join(repoRoot, 'web', 'dist'),
    // 30 с: пульс раз в 10 с, один пропуск не теряет аренду, а умерший воркер замечен меньше чем за минуту.
    leaseSeconds: Number(env.LEASE_SECONDS ?? 30),
    defaultBudget: Number(env.BUDGET_DEFAULT ?? 600),
  }
}
