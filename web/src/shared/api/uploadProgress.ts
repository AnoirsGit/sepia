import { create } from 'zustand'

/**
 * Ход загрузки большого файла (LoRA). В `Api.uploadLora` места для обратного вызова нет, поэтому прогресс идёт
 * через этот маленький стор: http.ts и подделка пишут сюда, окно выбора LoRA читает.
 */
export const useUploadProgress = create<{ pct: number | null; set: (p: number | null) => void }>((set) => ({ pct: null, set: (pct) => set({ pct }) }))
