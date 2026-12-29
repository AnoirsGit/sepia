import { create } from 'zustand'
import type { Pipeline } from '@contract'
import { api, errorText } from '@/shared/api'

interface PState {
  pipelines: Pipeline[]
  loaded: boolean
  error: string | null
  load: () => Promise<void>
}

let going: Promise<void> | null = null

export const usePipelines = create<PState>((set, get) => ({
  pipelines: [], loaded: false, error: null,
  // Просят сразу несколько экранов — запрос один. Не вышло — это не «загружено»: лента при следующем опросе попросит ещё раз.
  load: () => get().loaded ? Promise.resolve() : (going ??= api.listPipelines().then(
    (pipelines) => set({ pipelines, loaded: true, error: null }),
    (e) => set({ error: errorText(e) }),
  ).finally(() => { going = null })),
}))

export const pipelineById = (list: Pipeline[], id: string) => list.find((p) => p.id === id)
