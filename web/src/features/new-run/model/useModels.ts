import { useEffect } from 'react'
import { create } from 'zustand'
import type { ModelFile, ModelKind } from '@contract'
import { api } from '@/shared/api'

interface ModelState {
  lists: Partial<Record<ModelKind, ModelFile[]>>
  load: (kind: ModelKind) => Promise<void>
  /** Сменить семейство вручную (null — снять выбор) и перечитать список вида. */
  setFamily: (kind: ModelKind, name: string, family: string | null) => Promise<void>
}

/** Файлы моделей по видам — то, что лежит на диске у ComfyUI; в пайплайне списка вариантов нет. */
export const useModelStore = create<ModelState>((set, get) => ({
  lists: {},
  async load(kind) {
    const list = await api.listModels(kind)
    set((s) => ({ lists: { ...s.lists, [kind]: list } }))
  },
  async setFamily(kind, name, family) {
    await api.setModelFamily(kind, name, family)
    await get().load(kind)
  },
}))

export function useModels(kind: ModelKind | undefined): ModelFile[] | null {
  const list = useModelStore((s) => (kind ? s.lists[kind] : undefined))
  useEffect(() => { if (kind) void useModelStore.getState().load(kind).catch(() => {}) }, [kind])
  return list ?? null
}
