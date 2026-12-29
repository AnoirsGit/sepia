import { create } from 'zustand'
import type { LbPos } from '../lib/nav'

export interface LbCandidate {
  /** Какой это вариант: «Акварель», `orig`. По нему листают один стиль по всем файлам, поэтому у двух картинок он бывает общим. */
  id: string
  /** Чем эта картинка отличается от всех остальных. Нет — хватает `id`. */
  key?: string
  label: string
  url: string
  /** Маленькая картинка для списка вариантов; нет — берём сам файл. */
  thumb?: string | null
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

export const lbKey = (c: LbCandidate): string => c.key ?? c.id

/** Открыть просмотр на заданной картинке — по `key`, а где его нет, по `id`. Такой нет — на первой. */
export function openAt(files: LbFile[], fileName: string, key: string): void {
  const file = Math.max(0, files.findIndex((f) => f.name === fileName))
  const cand = Math.max(0, files[file]?.candidates.findIndex((c) => lbKey(c) === key) ?? 0)
  useLightbox.getState().open(files, { file, cand })
}
