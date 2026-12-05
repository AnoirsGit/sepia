import { create } from 'zustand'
import type { Task } from '@contract'
import { api, errorText } from '@/shared/api'

interface TState {
  tasks: Task[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
}

/** Каталог «задача × модель» (`GET /tasks`, шаг 6в): кнопки «Что сделать» и строки «Модель» обеих форм. */
export const useTasks = create<TState>((set, get) => ({
  tasks: [], loaded: false, error: null,
  async load() {
    if (get().loaded) return
    try {
      set({ tasks: await api.listTasks(), loaded: true, error: null })
    } catch (e) {
      set({ error: errorText(e), loaded: true })
    }
  },
}))
