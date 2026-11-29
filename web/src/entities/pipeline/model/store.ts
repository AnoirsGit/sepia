import { create } from 'zustand'
import type { Pipeline } from '@contract'
import { api, errorText } from '@/shared/api'

interface PState {
  pipelines: Pipeline[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
}

export const usePipelines = create<PState>((set, get) => ({
  pipelines: [], loaded: false, error: null,
  async load() {
    if (get().loaded) return
    try {
      set({ pipelines: await api.listPipelines(), loaded: true, error: null })
    } catch (e) {
      set({ error: errorText(e), loaded: true })
    }
  },
}))

export const pipelineById = (list: Pipeline[], id: string) => list.find((p) => p.id === id)
