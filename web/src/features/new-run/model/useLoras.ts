import { useEffect, useMemo } from 'react'
import { create } from 'zustand'
import type { FamilyInfo, LoraFile } from '@contract'
import { api, errorText } from '@/shared/api'

export interface PendingLora { family: string; name: string; url: string; since: number; failed?: string }

/** Ключ вкладки «Все»: `listLoras()` без семейства. Настоящее семейство так называться не может (латиница, цифры, «_», «-»). */
export const ALL = '*'

interface LoraState {
  lists: Record<string, LoraFile[]>
  families: FamilyInfo[]
  pending: PendingLora[]
  load: (key: string) => Promise<void>
  loadFamilies: () => Promise<void>
  /** Сменить семейство вручную (null — снять выбор) и перечитать все открытые списки: файл мог уехать на другую вкладку. */
  setFamily: (name: string, family: string | null) => Promise<LoraFile>
  fetch: (url: string, family: string) => Promise<void>
  tick: (key: string) => Promise<void>
}

const POLL_MS = 5000
const GIVE_UP_MS = 30 * 60_000

/**
 * LoRA по семействам и скачивания по ссылке. Скачивание — «ответ сразу, файл позже»: строка «качается…» живёт здесь,
 * а не в окне выбора, поэтому переживает его закрытие; опрос списка раз в 5 с до 30 минут.
 */
export const useLoraStore = create<LoraState>((set, get) => ({
  lists: {}, families: [], pending: [],
  async load(key) {
    const list = await api.listLoras(key === ALL ? undefined : key)
    set((s) => ({ lists: { ...s.lists, [key]: list } }))
  },
  async loadFamilies() {
    if (get().families.length) return
    set({ families: await api.loraFamilies() })
  },
  async setFamily(name, family) {
    const f = await api.setLoraFamily(name, family)
    await Promise.all(Object.keys(get().lists).map((k) => get().load(k).catch(() => {})))
    return f
  },
  async fetch(url, family) {
    const r = await api.fetchLora(url, family)
    set((s) => ({ pending: [...s.pending.filter((p) => p.name !== r.name), { family, name: r.name, url, since: Date.now() }] }))
  },
  async tick(key) {
    await get().load(key).catch(() => {})
    const have = new Set((get().lists[key] ?? []).map((l) => l.name))
    set((s) => ({
      pending: s.pending
        .filter((p) => !((key === ALL || p.family === key) && have.has(p.name)))
        .map((p) => (!p.failed && Date.now() - p.since > GIVE_UP_MS ? { ...p, failed: 'Файл не появился за 30 минут. Проверь ссылку и попробуй ещё раз.' } : p)),
    }))
  },
}))

/** Список LoRA семейства (или `ALL` — все) + опрос, пока что-то качается. */
export function useLoras(family: string | undefined) {
  const list = useLoraStore((s) => (family ? s.lists[family] : undefined))
  const all = useLoraStore((s) => s.pending) // сам массив стабилен; фильтр — вне селектора, иначе каждый рендер даёт «новое» значение
  const pending = useMemo(() => all.filter((p) => family === ALL || p.family === family), [all, family])
  const waiting = pending.some((p) => !p.failed)
  useEffect(() => { if (family) void useLoraStore.getState().load(family).catch(() => {}) }, [family])
  useEffect(() => {
    if (!family || !waiting) return
    const t = setInterval(() => void useLoraStore.getState().tick(family), POLL_MS)
    return () => clearInterval(t)
  }, [family, waiting])
  return { list: list ?? null, pending }
}

/** Семейства из пайплайнов (вкладки и выбор семейства). */
export function useFamilies(): FamilyInfo[] {
  const families = useLoraStore((s) => s.families)
  useEffect(() => { void useLoraStore.getState().loadFamilies().catch(() => {}) }, [])
  return families
}

export { errorText }
