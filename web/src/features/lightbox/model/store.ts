import { create } from 'zustand'
import type { LbPos } from '../lib/nav'

export interface LbCandidate {
  id: string
  label: string
  url: string
  kind: 'image' | 'video'
  path?: string | null
  gpuSeconds?: number | null
  media?: { width: number | null; height: number | null; bytes: number | null } | null
  /** Для отметки «лучший»: какой шаг какого прогона (у оригинала нет). */
  star?: { runId: string; seq: number; starred: boolean } | null
}
export interface LbFile { name: string; title: string; candidates: LbCandidate[] }

interface LbState {
  files: LbFile[]
  pos: LbPos
  isOpen: boolean
  open: (files: LbFile[], pos: LbPos) => void
  close: () => void
  setPos: (pos: LbPos) => void
}

/** Просмотр на весь экран один на приложение: его открывают из ленты, страницы прогона и сравнения. */
export const useLightbox = create<LbState>((set) => ({
  files: [], pos: { file: 0, cand: 0 }, isOpen: false,
  open: (files, pos) => set({ files, pos, isOpen: files.length > 0 }),
  close: () => set({ isOpen: false }),
  setPos: (pos) => set({ pos }),
}))

/** Открыть просмотр на варианте с заданным id (если такого нет — на первом). */
export function openAt(files: LbFile[], fileName: string, candId: string): void {
  const file = Math.max(0, files.findIndex((f) => f.name === fileName))
  const cand = Math.max(0, files[file]?.candidates.findIndex((c) => c.id === candId) ?? 0)
  useLightbox.getState().open(files, { file, cand })
}
