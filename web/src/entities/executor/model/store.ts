import { create } from 'zustand'
import type { ComfyQueue, Executor } from '@contract'
import { api, errorText } from '@/shared/api'

interface ExecutorState {
  executor: Executor | null
  error: string | null
  busy: boolean // кнопка нажата, ответа ещё нет
  refresh: () => Promise<void>
  /** «Запустить»: разово поднять ComfyUI. */
  start: () => Promise<void>
  /** «Играю до …». */
  hold: (until: Date) => Promise<void>
  /** Снять паузу, вернуть автоматику. */
  release: () => Promise<void>
}

/** Состояние исполнителя читают боковая полоса, шапка телефона и страница «Карта»: один опрос на всех. */
export const useExecutor = create<ExecutorState>((set) => {
  const act = async (f: () => Promise<Executor>) => {
    set({ busy: true })
    try { set({ executor: await f(), error: null, busy: false }) } catch (e) { set({ error: errorText(e), busy: false }) }
  }
  return {
    executor: null, error: null, busy: false,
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
