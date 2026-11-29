import { create } from 'zustand'
import type { GpuStatus, Run, RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'

interface RunsState {
  runs: Run[]
  details: Record<string, RunDetail>
  gpu: GpuStatus | null
  error: string | null
  loaded: boolean
  refresh: () => Promise<void>
}

/**
 * Один общий опрос на всё приложение: полоса карты и очередь читают отсюда. Подробности (шаги, события)
 * подтягиваем только для прогонов, которые изменились, — чтобы настоящий сервер не получал N запросов в секунду.
 */
export const useRuns = create<RunsState>((set, get) => ({
  runs: [], details: {}, gpu: null, error: null, loaded: false,
  async refresh() {
    try {
      const [gpu, runs] = await Promise.all([api.gpu(), api.listRuns()])
      const have = get().details
      const stale = runs.filter((r) => have[r.id]?.run.updatedAt !== r.updatedAt || have[r.id]?.run.status !== r.status)
      const fresh = await Promise.all(stale.map((r) => api.getRun(r.id).catch(() => null)))
      const details = { ...have }
      fresh.forEach((d) => { if (d) details[d.run.id] = d })
      set({ gpu, runs, details, error: null, loaded: true })
    } catch (e) {
      // Карту/список не получили — не роняем экран, а говорим словами; прошлые данные остаются.
      set({ error: errorText(e), loaded: true })
    }
  },
}))
