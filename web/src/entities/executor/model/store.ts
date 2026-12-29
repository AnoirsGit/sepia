import { create } from 'zustand'
import type { ComfyJob, ComfyQueue, Executor } from '@contract'
import { api, errorText } from '@/shared/api'

interface ExecutorState {
  executor: Executor | null
  error: string | null
  busy: boolean // кнопка нажата, ответа ещё нет
  /** Почему не вышло то, о чём просили кнопкой. Отдельно от `error`: тот стирает первый же удачный опрос, через три секунды. */
  failed: string | null
  /** Что ComfyUI считает прямо сейчас: по этому видно, своя там задача или чужая. */
  jobs: ComfyJob[] | null
  lookJobs: () => Promise<void>
  refresh: () => Promise<void>
  /** «Запустить»: разово поднять ComfyUI. */
  start: () => Promise<void>
  /** «Играю до …». */
  hold: (until: Date) => Promise<void>
  /** Снять паузу, вернуть автоматику. */
  release: () => Promise<void>
}

let looking: Promise<void> | null = null

/** Состояние исполнителя читают шапка и страница «Видеокарта»: один опрос на всех. */
export const useExecutor = create<ExecutorState>((set) => {
  const act = async (f: () => Promise<Executor>) => {
    set({ busy: true, failed: null })
    try { set({ executor: await f(), error: null, busy: false }) } catch (e) { set({ failed: errorText(e), busy: false }) }
  }
  return {
    executor: null, error: null, busy: false, failed: null, jobs: null,
    lookJobs: () => (looking ??= api.comfyQueue().then((q) => set({ jobs: q.running }), () => set({ jobs: null })).finally(() => { looking = null })),
    async refresh() {
      try { set({ executor: await api.executor(), error: null }) } catch (e) { set({ error: errorText(e) }) }
    },
    start: () => act(() => api.setDesired('up')),
    hold: (until) => act(() => api.setHold(until.toISOString())),
    release: () => act(() => api.setHold(null)),
  }
})

export async function loadQueue(): Promise<ComfyQueue> {
  return api.comfyQueue()
}
