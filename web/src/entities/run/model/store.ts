import { create } from 'zustand'
import type { GpuStatus, Run, RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'
import { useHistory } from './history'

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

const withStar = (list: RunDetail[], runId: string, seq: number, v: boolean): RunDetail[] =>
  list.map((d) => (d.run.id === runId ? { ...d, steps: d.steps.map((x) => (x.seq === seq ? { ...x, starred: v } : x)) } : d))

/**
 * Поставить или снять отметку «лучший»: сразу показываем (человеку не ждать ответа сервера), потом просим сервер; не
 * получилось — возвращаем как было и говорим словами. Правим и ленту, и историю: один и тот же прогон бывает в обеих,
 * а старый — только в истории. Возвращает, что в итоге стоит.
 */
export async function setStar(runId: string, seq: number, on: boolean): Promise<boolean> {
  const show = (v: boolean) => {
    useRuns.setState((s) => ({ feed: withStar(s.feed, runId, seq, v) }))
    useHistory.setState((s) => ({ list: withStar(s.list, runId, seq, v) }))
  }
  const was = localStar(runId, seq) ?? !on
  show(on)
  try {
    await api.starStep(runId, seq, on)
    return on
  } catch (e) {
    show(was)
    useRuns.setState({ error: errorText(e) })
    return was
  }
}

/** Что стоит сейчас по нашим данным; undefined — такого прогона у нас нет. Лента свежее истории, поэтому первая. */
const localStar = (runId: string, seq: number): boolean | undefined =>
  [...useRuns.getState().feed, ...useHistory.getState().list].find((d) => d.run.id === runId)?.steps.find((x) => x.seq === seq)?.starred

/** Переключить отметку. Прогон, открытый по старой ссылке, есть только у сервера — тогда спрашиваем его, а не гадаем. */
export async function toggleStar(runId: string, seq: number): Promise<boolean> {
  let cur = localStar(runId, seq)
  if (cur === undefined) {
    try { cur = !!(await api.getRun(runId)).steps.find((x) => x.seq === seq)?.starred } catch (e) { useRuns.setState({ error: errorText(e) }); return false }
  }
  return setStar(runId, seq, !cur)
}

/** Убрать прогон из ленты и из истории: файлы на диске остаются. */
export async function hideRunNow(runId: string): Promise<void> {
  await api.hideRun(runId)
  const rest = (list: RunDetail[]) => list.filter((d) => d.run.id !== runId)
  useRuns.setState((s) => ({ feed: rest(s.feed), runs: s.runs.filter((r) => r.id !== runId) }))
  useHistory.setState((s) => ({ list: rest(s.list) }))
}
