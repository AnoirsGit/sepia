// Клиент ComfyUI только для чтения: три GET-запроса. Ничего не ставит в очередь и не прерывает —
// ComfyUI владельца, в его очереди бывают чужие задачи (контракт, правило 8).
import type { GpuStatus } from '../../shared/types.ts'
import type { Workflow } from './pipelines.ts'

const TIMEOUT_MS = 2000

async function getJson(base: string, path: string): Promise<any> {
  const res = await fetch(base + path, { signal: AbortSignal.timeout(TIMEOUT_MS) })
  if (!res.ok) throw new Error(`${path}: ответ ${res.status}`)
  return res.json()
}

const DOWN: GpuStatus = { comfy: 'down', device: null, vramTotalMb: null, vramFreeMb: null, queueRunning: 0, queuePending: 0 }

export async function gpuStatus(base: string): Promise<GpuStatus> {
  try {
    const stats = await getJson(base, '/system_stats')
    const queue = await getJson(base, '/queue')
    const dev = stats.devices?.[0]
    const mb = (bytes: unknown) => (typeof bytes === 'number' ? Math.round(bytes / 1024 / 1024) : null)
    return {
      comfy: 'up',
      device: dev?.name ?? null,
      vramTotalMb: mb(dev?.vram_total),
      vramFreeMb: mb(dev?.vram_free),
      queueRunning: queue.queue_running?.length ?? 0,
      queuePending: queue.queue_pending?.length ?? 0,
    }
  } catch {
    return DOWN
  }
}

export interface CheckResult {
  ok: boolean
  missing: string[]
  reachable: boolean
}

// Входы, в которых графы называют файл модели. Остальные списки (например, LoadImage.image) — не модели.
const MODEL_INPUTS = /_name$/

/** Каких нод не хватает в ComfyUI и каких файлов моделей нет в списках вариантов загрузчиков. */
export async function checkPipeline(base: string, wf: Workflow): Promise<CheckResult> {
  let info: any
  try {
    info = await getJson(base, '/object_info')
  } catch {
    return { ok: false, missing: [], reachable: false }
  }
  const missing: string[] = []
  for (const node of Object.values(wf)) {
    const def = info[node.class_type]
    if (!def) {
      const text = `нода ${node.class_type}`
      if (!missing.includes(text)) missing.push(text)
      continue
    }
    for (const [input, value] of Object.entries(node.inputs)) {
      if (!MODEL_INPUTS.test(input) || typeof value !== 'string') continue
      const spec = def.input?.required?.[input] ?? def.input?.optional?.[input]
      const options = spec?.[0]
      if (Array.isArray(options) && !options.includes(value)) {
        const text = `модель ${value} (${node.class_type}.${input})`
        if (!missing.includes(text)) missing.push(text)
      }
    }
  }
  return { ok: missing.length === 0, missing, reachable: true }
}
