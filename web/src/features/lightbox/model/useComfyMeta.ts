import { useEffect, useState } from 'react'
import type { ComfyMeta } from '@contract'
import { api } from '@/shared/api'

/** Что внутри файла самого ComfyUI. Спрашиваем, только когда его открыли: сервер ради этого читает сам файл. */
export function useComfyMeta(item: string | null): ComfyMeta | null {
  const [got, setGot] = useState<{ item: string; meta: ComfyMeta } | null>(null)
  useEffect(() => {
    if (!item) return
    let dead = false
    api.comfyMeta(item).then((meta) => { if (!dead) setGot({ item, meta }) }, () => { /* не прочлось — покажем остальное */ })
    return () => { dead = true }
  }, [item])
  return got && got.item === item ? got.meta : null
}
