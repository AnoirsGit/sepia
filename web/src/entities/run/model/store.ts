import { create } from 'zustand'
import type { GpuStatus, Run, RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'

interface RunsState {
  /** Лента: последние прогоны с шагами, свежие сверху. */
  feed: RunDetail[]
  /** Те же прогоны без шагов — для строк и счётчиков. */
  runs: Run[]
  gpu: GpuStatus | null
  error: string | null
  loaded: boolean
  refresh: () => Promise<void>
}

/** Сколько прогонов держим в ленте. */
export const FEED_LIMIT = 30

/**
 * Один общий опрос на всё приложение: карта в боковой панели и лента читают отсюда. Один запрос на ленту
 * вместо запроса на каждый прогон. Частоту выбирает `feedInterval`.
 */
export const useRuns = create<RunsState>((set) => ({
  feed: [], runs: [], gpu: null, error: null, loaded: false,
  async refresh() {
    try {
      const [gpu, feed] = await Promise.all([api.gpu(), api.recentRuns(FEED_LIMIT)])
      set({ gpu, feed, runs: feed.map((d) => d.run), error: null, loaded: true })
    } catch (e) {
      // Карту/ленту не получили — не роняем экран, а говорим словами; прошлые данные остаются.
      set({ error: errorText(e), loaded: true })
    }
  },
}))

/** Пока хоть что-то идёт или ждёт — раз в 2 секунды, иначе — раз в 15. */
export const feedInterval = (runs: Run[]): number =>
  runs.some((r) => r.status === 'running' || r.status === 'queued' || r.status === 'cancelling') ? 2000 : 15000

/**
 * Отметка «лучший» на шаге: сразу показываем в ленте (человеку не ждать ответа сервера), потом просим сервер;
 * не получилось — возвращаем как было и говорим словами.
 */
export async function toggleStar(runId: string, seq: number): Promise<boolean> {
  const set = (v: boolean) => useRuns.setState((s) => ({
    feed: s.feed.map((d) => (d.run.id === runId ? { ...d, steps: d.steps.map((x) => (x.seq === seq ? { ...x, starred: v } : x)) } : d)),
  }))
  const cur = useRuns.getState().feed.find((d) => d.run.id === runId)?.steps.find((x) => x.seq === seq)?.starred ?? false
  set(!cur)
  try {
    await api.starStep(runId, seq, !cur)
    return !cur
  } catch (e) {
    set(cur)
    useRuns.setState({ error: errorText(e) })
    return cur
  }
}

/** Убрать прогон из ленты: файлы на диске остаются. */
export async function hideRunNow(runId: string): Promise<void> {
  await api.hideRun(runId)
  useRuns.setState((s) => ({ feed: s.feed.filter((d) => d.run.id !== runId), runs: s.runs.filter((r) => r.id !== runId) }))
}
