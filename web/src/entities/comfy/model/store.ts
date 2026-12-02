import { create } from 'zustand'
import type { ComfyBatch } from '@contract'
import { api, errorText } from '@/shared/api'
import { appendBatches } from '../lib/feed'

const PAGE = 40

interface CState {
  batches: ComfyBatch[]
  next: string | null
  available: boolean
  loaded: boolean
  busy: boolean
  error: string | null
  /** Первая страница; повторный вызов обновляет список с начала (новые файлы появляются сверху). */
  load: () => Promise<void>
  more: () => Promise<void>
}

/** Результаты ComfyUI для ленты. Читаем только по просьбе (выбран «ComfyUI» или «всё»): ленте sepia они не нужны. */
export const useComfy = create<CState>((set, get) => ({
  batches: [], next: null, available: true, loaded: false, busy: false, error: null,
  async load() {
    if (get().busy) return
    set({ busy: true })
    try {
      const p = await api.comfyResults(PAGE)
      set({ batches: p.batches, next: p.next, available: p.available, loaded: true, busy: false, error: null })
    } catch (e) {
      set({ busy: false, loaded: true, error: errorText(e) })
    }
  },
  async more() {
    const { next, busy } = get()
    if (!next || busy) return
    set({ busy: true })
    try {
      const p = await api.comfyResults(PAGE, next)
      set((s) => ({ batches: appendBatches(s.batches, p.batches), next: p.next, busy: false, error: null }))
    } catch (e) {
      set({ busy: false, error: errorText(e) })
    }
  },
}))
