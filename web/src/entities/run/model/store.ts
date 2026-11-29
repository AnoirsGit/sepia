import { create } from 'zustand'
import type { GpuStatus, Run } from '@contract'
import { api, errorText } from '@/shared/api'

interface RunsState {
  runs: Run[]
  gpu: GpuStatus | null
  error: string | null
  loaded: boolean
  refresh: () => Promise<void>
}

/**
 * Один общий опрос на всё приложение: полоса карты и очередь читают отсюда. Сколько шагов готово,
 * список знает сам (`Run.doneSteps`), поэтому за каждым прогоном отдельно не ходим.
 */
export const useRuns = create<RunsState>((set) => ({
  runs: [], gpu: null, error: null, loaded: false,
  async refresh() {
    try {
      const [gpu, runs] = await Promise.all([api.gpu(), api.listRuns()])
      set({ gpu, runs, error: null, loaded: true })
    } catch (e) {
      // Карту/список не получили — не роняем экран, а говорим словами; прошлые данные остаются.
      set({ error: errorText(e), loaded: true })
    }
  },
}))
