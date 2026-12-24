// Настройки из окружения. Значения по умолчанию — для запуска на этой машине без .env.
import { fileURLToPath } from 'node:url'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { loadRoots, type Root } from './roots.ts'
import { loadProfiles } from './profiles.ts'
import type { DutyFiles } from './duty.ts'
import type { CommandProfile } from '../../shared/types.ts'

// Корень репозитория: server/src/config.ts → на два уровня выше папки src.
const repoRoot = fileURLToPath(new URL('../../', import.meta.url))

/** `~` или `~/папка` в начале — домашняя папка. */
export function expandHome(p: string): string {
  return p === '~' || p.startsWith('~/') ? join(homedir(), p.slice(1)) : p
}

/** Времена gate (шаг 3): лестница простоя, пульс, ожидание запуска. Всё в миллисекундах; в окружении — в минутах и секундах. */
export interface GateConfig {
  unit: string // служба пользователя, которая запускает ComfyUI
  tickMs: number // как часто gate смотрит на мир и пишет пульс
  staleMs: number // пульс старше этого — gate считается молчащим (offline)
  freeAfterMs: number // простой, после которого выгружаем модели (/free)
  stopAfterMs: number // простой, после которого гасим службу
  recentMs: number // чужая или своя задача моложе этого не даёт погасить
  startTimeoutMs: number // сколько ждать ответа ComfyUI после запуска
  retryMs: number // через сколько повторять запуск после неудачи, если работа ещё ждёт
}

export interface Config {
  executorName: string // имя строки в executors: машина, где стоит карта
  gate: GateConfig
  port: number
  host: string // как задано: может быть списком через запятую
  hosts: string[] // адреса, на которых слушаем
  allowedHosts: string[] // SEPIA_ALLOWED_HOSTS: дополнительные имена в заголовке Host (защита от DNS rebinding)
  databaseUrl: string
  comfyUrl: string
  comfyPollMs: number // как часто воркер спрашивает ComfyUI, готова ли задача
  cancelTimeoutMs: number // сколько ждём, что ComfyUI подтвердит остановку задачи; дольше — прогон failed (шаг 4)
  dataDir: string
  pipelinesDir: string
  minePipelinesDir: string // свои пайплайны (ops/import-workflow.mjs), вне git; побеждают встроенные с тем же id
  familiesFile: string // ручной выбор семейства LoRA и моделей (свой файл sepia, не папка ComfyUI)
  modelsRoot: string // models/ у ComfyUI (только чтение): diffusion_models, unet, text_encoders, clip, vae
  comfyInputDir: string | null // input/ ComfyUI на этом же ПК: входы кладутся туда ссылкой (localinput.ts); null — загрузка по HTTP
  loraRoot: string // папка LoRA у ComfyUI; `~` раскрыт
  outputRoot: string // куда кладём результаты: путь корня `outputs`; `~` в начале раскрыт
  roots: Root[] // корни из roots.json (шаг 1г); пути абсолютные, наружу по API не отдаются
  commands: CommandProfile[] // профили команд клиента (шаг 9д); пусто — команды выключены
  /** Общий замок карты с программами мимо очереди (шаг 9д): его берут шаги-команды. null — выключен. */
  gpuLockFile: string | null
  /** Регулятор карты (шаг 9д): файлы настройки и общего отдыха — одни на все программы этого ПК. null — выключен. */
  gpuDuty: DutyFiles | null
  webDist: string // собранный интерфейс; если index.html там нет — сервер отдаёт только API
  leaseSeconds: number // сколько живёт аренда прогона без пульса воркера
  defaultBudget: number // секунд карты на прогон, если в запросе не сказано (проверяется с шага 5)
  approvalTtlMs: number // сколько живёт согласие на цену, пока прогон не начался
  stepDeadline: { factor: number; minMs: number; blindMs: number } // срок шага: во сколько раз дольше оценки можно считать, нижняя граница и срок, когда своей истории ещё нет
}

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const host = env.HOST ?? '127.0.0.1' // только локально и тейлнет: в контракте нет ключей доступа
  const dataDir = env.DATA_DIR ?? join(repoRoot, 'data')
  // Корень `outputs` — OUTPUT_ROOT, пока roots.json не назвал его иначе. Плохой корень (`~`, `/`) — ошибка старта.
  const roots = loadRoots(env, expandHome(env.OUTPUT_ROOT ?? join(dataDir, 'outputs')))
  // Умолчания — общие файлы этого ПК: ими уже пользуются программы мимо очереди. Пустая строка выключает. Спрашиваем и
  // окружение процесса: набор переменных, собранный руками (тесты), не должен нечаянно взять настоящий замок карты.
  const shared = (name: string, d: string) => { const v = env[name] ?? process.env[name] ?? d; return v === '' ? null : expandHome(v) }
  const cooldown = shared('GPU_COOLDOWN_FILE', '~/.cache/gpu.cooldown')
  const min = (v: string | undefined, d: number) => Number(v ?? d) * 60_000
  return {
    executorName: env.EXECUTOR_NAME ?? hostname(),
    gate: {
      unit: env.COMFY_UNIT ?? 'sepia-comfy.service',
      tickMs: Number(env.GATE_TICK_MS ?? 3000),
      staleMs: Number(env.GATE_STALE_S ?? 15) * 1000,
      freeAfterMs: min(env.GATE_FREE_AFTER_MIN, 2),
      stopAfterMs: min(env.GATE_STOP_AFTER_MIN, 20),
      recentMs: min(env.GATE_RECENT_MIN, 10),
      startTimeoutMs: Number(env.GATE_START_TIMEOUT_S ?? 240) * 1000,
      retryMs: min(env.GATE_RETRY_MIN, 5),
    },
    roots,
    commands: loadProfiles(env),
    gpuLockFile: shared('GPU_LOCK_FILE', '~/.cache/gpu.lock'),
    gpuDuty: cooldown === null ? null : { settings: expandHome(env.GPU_DUTY_FILE ?? '~/.config/lantern/gpu.env'), cooldown, smi: env.NVIDIA_SMI ?? 'nvidia-smi' },
    port: Number(env.PORT ?? 8801),
    host,
    hosts: host.split(',').map((h) => h.trim()).filter(Boolean),
    allowedHosts: (env.SEPIA_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim()).filter(Boolean),
    databaseUrl: env.DATABASE_URL ?? 'postgres://sepia:sepia@127.0.0.1:55432/sepia',
    comfyUrl: env.COMFY_URL ?? 'http://127.0.0.1:8188',
    comfyPollMs: Number(env.COMFY_POLL_MS ?? 500),
    // 120 с: ComfyUI прерывает задачу между шагами сэмплера и нодами; тяжёлая нода (декодирование VAE, кодирование видео) идёт десятки секунд.
    cancelTimeoutMs: Number(env.CANCEL_TIMEOUT_S ?? 120) * 1000,
    dataDir,
    familiesFile: expandHome(env.LORA_FAMILIES_FILE ?? join(dataDir, 'lora-families.json')),
    modelsRoot: expandHome(env.MODELS_ROOT ?? '~/Desktop/ComfyUI/models'),
    // Только явно: тесты ходят в подделку ComfyUI и не должны писать в настоящую папку input.
    comfyInputDir: env.COMFY_INPUT_DIR ? expandHome(env.COMFY_INPUT_DIR) : null,
    loraRoot: expandHome(env.LORA_ROOT ?? '~/Desktop/ComfyUI/models/loras'),
    outputRoot: roots.find((r) => r.id === 'outputs')!.path,
    pipelinesDir: env.PIPELINES_DIR ?? join(repoRoot, 'pipelines'),
    minePipelinesDir: expandHome(env.MINE_PIPELINES_DIR ?? join(dataDir, 'pipelines')),
    webDist: env.WEB_DIST ?? join(repoRoot, 'web', 'dist'),
    // 30 с: пульс раз в 10 с, один пропуск не теряет аренду, а умерший воркер замечен меньше чем за минуту.
    leaseSeconds: Number(env.LEASE_SECONDS ?? 30),
    defaultBudget: Number(env.BUDGET_DEFAULT ?? 600),
    // Сутки: к одной карте очередь бывает на часы, согласие не должно протухнуть, пока прогон ждёт своей очереди.
    approvalTtlMs: Number(env.APPROVAL_TTL_S ?? 86400) * 1000,
    // Срок — от плохой оценки и зависшей ноды, не от честной работы: в 4 раза дольше оценки, но не меньше 10 минут
    // (первый шаг грузит модели, а оценка из описания пайплайна бывает далека от правды).
    // Без своей истории срок широкий — 6 часов: гасить честную долгую задачу хуже, чем подождать.
    stepDeadline: { factor: Number(env.STEP_DEADLINE_FACTOR ?? 4), minMs: Number(env.STEP_DEADLINE_MIN_S ?? 600) * 1000, blindMs: Number(env.STEP_DEADLINE_BLIND_S ?? 21600) * 1000 },
  }
}
