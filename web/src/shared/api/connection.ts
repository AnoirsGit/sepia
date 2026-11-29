import { create } from 'zustand'

/**
 * Состояние потока событий. Интерфейс `Api.subscribe` не умеет сообщать об обрыве (только отдаёт события),
 * а экрану нужна полоса «связь потеряна, переподключаюсь». Поэтому http.ts и mock.ts пишут сюда сами.
 * Предложение для контракта: третий аргумент `onState` в `subscribe` — см. отчёт.
 */
export type StreamState = 'idle' | 'open' | 'lost'

export const useConnection = create<{ state: StreamState; set: (s: StreamState) => void }>((set) => ({
  state: 'idle',
  set: (state) => set({ state }),
}))
