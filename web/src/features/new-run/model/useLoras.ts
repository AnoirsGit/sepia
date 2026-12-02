import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { LoraFile } from '@contract'
import { api, errorText } from '@/shared/api'

export interface PendingLora { family: string; name: string; url: string; since: number; failed?: string }

interface LoraState {
  lists: Record<string, LoraFile[]>
  pending: PendingLora[]
  load: (family: string) => Promise<void>
  fetch: (url: string, family: string) => Promise<void>
  tick: (family: string) => Promise<void>
}

const POLL_MS = 5000
const GIVE_UP_MS = 30 * 60_000

/**
 * LoRA по семействам и скачивания по ссылке. Скачивание — «ответ сразу, файл позже»: строка «качается…» живёт здесь,
 * а не в окне выбора, поэтому переживает его закрытие; опрос списка раз в 5 с до 30 минут.
 */
export const useLoraStore = create<LoraState>((set, get) => ({
  lists: {}, pending: [],
  async load(family) {
    const list = await api.listLoras(family)
    set((s) => ({ lists: { ...s.lists, [family]: list } }))
  },
  async fetch(url, family) {
    const r = await api.fetchLora(url, family)
    set((s) => ({ pending: [...s.pending.filter((p) => p.name !== r.name), { family, name: r.name, url, since: Date.now() }] }))
  },
  async tick(family) {
    await get().load(family).catch(() => {})
    const have = new Set((get().lists[family] ?? []).map((l) => l.name))
    set((s) => ({
      pending: s.pending
        .filter((p) => !(p.family === family && have.has(p.name)))
        .map((p) => (!p.failed && Date.now() - p.since > GIVE_UP_MS ? { ...p, failed: 'Файл не появился за 30 минут. Проверь ссылку и попробуй ещё раз.' } : p)),
    }))
  },
}))

/** Список LoRA семейства + опрос, пока что-то качается. */
export function useLoras(family: string | undefined) {
  const list = useLoraStore((s) => (family ? s.lists[family] : undefined))
  const all = useLoraStore((s) => s.pending) // сам массив стабилен; фильтр — вне селектора, иначе каждый рендер даёт «новое» значение
  const pending = useMemo(() => all.filter((p) => p.family === family), [all, family])
  const waiting = pending.some((p) => !p.failed)
  useEffect(() => { if (family) void useLoraStore.getState().load(family).catch(() => {}) }, [family])
  useEffect(() => {
    if (!family || !waiting) return
    const t = setInterval(() => void useLoraStore.getState().tick(family), POLL_MS)
    return () => clearInterval(t)
  }, [family, waiting])
  return { list: list ?? null, pending }
}

export { errorText }
