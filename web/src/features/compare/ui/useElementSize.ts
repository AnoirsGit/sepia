import { useEffect, useRef, useState } from 'react'
import type { Size } from '../lib/view'

/** Размер элемента в пикселях, живой: окно сравнения пересчитывает «по размеру» при повороте телефона и смене режима. */
export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState<Size>({ w: 0, h: 0 })
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => setSize({ w: el.clientWidth, h: el.clientHeight })
    read()
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, size] as const
}
