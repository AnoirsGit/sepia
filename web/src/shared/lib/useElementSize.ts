import { useLayoutEffect, useRef, useState } from 'react'
import type { Size } from './zoom'

/**
 * Размер элемента в пикселях, живой: по нему сравнение и просмотр пересчитывают «по размеру» при повороте телефона и
 * смене режима. Мерим до первой отрисовки, иначе картинка на миг появлялась бы пустым местом.
 */
export function useElementSize<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [size, setSize] = useState<Size>({ w: 0, h: 0 })
  useLayoutEffect(() => {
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
