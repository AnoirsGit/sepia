import { useEffect, useState } from 'react'
import type { Size } from '../lib/stepInfo'

const known = new Map<string, Size>()

/**
 * Настоящий размер файла по адресу. Про оригинал сервер размера не говорит, а без него нет ни «было → стало», ни рамки
 * точно по картинке. Файл просмотр и так подгружает заранее, поэтому лишней загрузки нет.
 */
export function useSize(url: string | null, kind: 'image' | 'video'): Size | null {
  const [, redraw] = useState(0)
  useEffect(() => {
    if (!url || known.has(url)) return
    let dead = false
    const done = (width: number, height: number) => { if (width && height) known.set(url, { width, height }); if (!dead) redraw((n) => n + 1) }
    if (kind === 'video') {
      const v = document.createElement('video')
      v.preload = 'metadata'
      v.onloadedmetadata = () => done(v.videoWidth, v.videoHeight)
      v.src = url
    } else {
      const i = new Image()
      i.onload = () => done(i.naturalWidth, i.naturalHeight)
      i.src = url
    }
    return () => { dead = true }
  }, [url, kind])
  return url ? known.get(url) ?? null : null
}
