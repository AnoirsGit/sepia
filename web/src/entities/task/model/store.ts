import { create } from 'zustand'
import type { Task } from '@contract'
import { api, errorText } from '@/shared/api'

interface TState {
  tasks: Task[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
}

let going: Promise<void> | null = null

/** Каталог «задача × модель» (`GET /tasks`, шаг 6в): кнопки «Что сделать» и строки «Модель» обеих форм. */
export const useTasks = create<TState>((set, get) => ({
  tasks: [], loaded: false, error: null,
  // Просят сразу несколько экранов — запрос один. Не вышло — это не «загружено»: лента при следующем опросе попросит ещё раз.
  load: () => get().loaded ? Promise.resolve() : (going ??= api.listTasks().then(
    (tasks) => set({ tasks, loaded: true, error: null }),
    (e) => set({ error: errorText(e) }),
  ).finally(() => { going = null })),
}))
