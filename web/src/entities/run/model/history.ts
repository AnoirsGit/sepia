import { create } from 'zustand'
import type { RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'

/** Сколько прогонов сервер отдаёт за раз — больше `GET /runs/recent` не даёт. */
export const HISTORY_LIMIT = 100

interface HistoryState {
  list: RunDetail[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
}

// Обложки просят сразу и меню, и страница: сто прогонов с шагами — один запрос, а не два.
let going: Promise<void> | null = null

/**
 * Прошлые прогоны глубже ленты: из них берутся «Работы» и обложки задач и стилей. Читается по просьбе экрана, а не по
 * таймеру: свежее всё равно приходит в ленту (`useRuns`), склеивает их `withFeed`.
 */
export const useHistory = create<HistoryState>((set) => ({
  list: [], loaded: false, error: null,
  load: () => (going ??= api.recentRuns(HISTORY_LIMIT).then(
    (list) => set({ list, loaded: true, error: null }),
    (e) => set({ error: errorText(e), loaded: true }),
  ).finally(() => { going = null })),
}))

/** История вместе с лентой: у прогона из ленты состояние свежее, повторов нет, новые сверху. */
export function withFeed(history: RunDetail[], feed: RunDetail[]): RunDetail[] {
  const fresh = new Set(feed.map((d) => d.run.id))
  return [...feed, ...history.filter((d) => !fresh.has(d.run.id))].sort((a, b) => Date.parse(b.run.createdAt) - Date.parse(a.run.createdAt))
}
