import type { ComfyQueue, GpuStatus, Run } from '@contract'
import { isFinished } from '@/entities/run/lib/status'

// Из чего собирать очередь, не опрашивая сервер лишний раз. Лента и счётчики карты и так приходят раз в две секунды;
// полный список прогонов и очередь ComfyUI просим, только когда по ним видно, что ленты мало.

/**
 * Лента держит последние прогоны, а первым в очереди стоит самый старый: его в ней может и не быть. Старое добираем из
 * полного списка; что лента знает, берём у неё — она свежее. Не старше её края и в ней нет — значит, прогон убрали.
 */
export function withOld(recent: Run[], all: Run[] | null, limit: number): Run[] {
  const edge = recent.at(-1)
  if (!all || !edge || recent.length < limit) return recent
  const known = new Set(recent.map((r) => r.id))
  return [...recent, ...all.filter((r) => !known.has(r.id) && r.createdAt <= edge.createdAt)]
}

/**
 * Когда перечитать полный список: ключ сменился — пора. null — лента не полна, старее в ней ничего нет. Место в очереди
 * считает сервер, поэтому прогон, начавшийся за краем ленты, сдвигает места тех, что в ней видны. Не видно только хода
 * самих старых — их перечитываем раз в 15 секунд, пока они не кончатся.
 */
export function deepKey(recent: Run[], runs: Run[], limit: number, now: number): string | null {
  const edge = recent.at(-1)
  if (!edge || recent.length < limit) return null
  const known = new Set(recent.map((r) => r.id))
  const old = runs.some((r) => !known.has(r.id) && !isFinished(r.status))
  return [edge.id, ...recent.filter((r) => !isFinished(r.status)).map((r) => `${r.id} ${r.status} ${r.position}`), old ? Math.floor(now / 15_000) : ''].join('|')
}

/**
 * Очередь ComfyUI по тому, что уже пришло. `mine` — на карте свой прогон. null — не знаем или спрашивать не о чем.
 * Проценты из снимка убраны: его берут, когда что-то сдвинулось, и к следующему взгляду они уже чужого шага.
 */
export function seenQueue(gpu: GpuStatus | null, snap: ComfyQueue | null, mine: boolean): ComfyQueue | null {
  if (!gpu || gpu.comfy === 'down') return null
  if (gpu.queueRunning + gpu.queuePending === 0) return { state: snap?.state ?? 'ready', at: null, running: [], pending: [] }
  if (mine && gpu.queuePending === 0) return null
  return snap && { ...snap, running: snap.running.map((j) => ({ ...j, progress: undefined })) }
}
