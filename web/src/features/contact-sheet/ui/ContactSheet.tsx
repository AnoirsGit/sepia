import { useEffect, useRef, useState } from 'react'
import { containIn, sheetCols, sheetLayout } from '../lib/layout'

export interface SheetItem { label: string; note?: string; url: string }

const CELL = 420
const FONT = '"Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif'

function load(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => resolve(null)
    img.src = url
  })
}

/**
 * Лист для показа: оригинал и все варианты одного файла сеткой с подписями, одной картинкой.
 * Рисуется в canvas прямо в браузере; «Скачать PNG» — обычная ссылка на готовую картинку.
 * Фон светлый и не зависит от темы интерфейса: лист показывают и печатают отдельно от него.
 */
export function ContactSheet({ title, items, fileName }: { title: string; items: SheetItem[]; fileName: string }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [href, setHref] = useState<string | null>(null)
  const [state, setState] = useState<'draw' | 'ready' | 'fail'>('draw')
  const key = JSON.stringify([title, items])

  useEffect(() => {
    let dead = false
    let blob: string | null = null
    setState('draw'); setHref(null)
    ;(async () => {
      const imgs = await Promise.all(items.map((i) => load(i.url)))
      const el = canvas.current
      if (dead || !el) return
      const L = sheetLayout({ count: items.length, cols: sheetCols(items.length), cell: CELL, gap: 24, pad: 48, titleH: 90, captionH: 70 })
      el.width = L.width; el.height = L.height
      const g = el.getContext('2d')!
      g.fillStyle = '#ffffff'; g.fillRect(0, 0, L.width, L.height)
      g.fillStyle = '#18181b'; g.font = `600 34px ${FONT}`; g.textBaseline = 'alphabetic'
      g.fillText(title, 48, 78)
      items.forEach((it, i) => {
        const { x, y } = L.cells[i]!
        g.fillStyle = '#f4f4f5'; g.fillRect(x, y, CELL, CELL)
        const img = imgs[i]
        if (img) {
          const f = containIn({ w: img.naturalWidth, h: img.naturalHeight }, CELL)
          g.imageSmoothingQuality = 'high'
          g.drawImage(img, x + f.x, y + f.y, f.w, f.h)
        } else { g.fillStyle = '#71717a'; g.font = `20px ${FONT}`; g.fillText('нет картинки', x + 20, y + 40) }
        g.fillStyle = '#18181b'; g.font = `600 24px ${FONT}`; g.fillText(it.label, x, y + CELL + 32, CELL)
        if (it.note) { g.fillStyle = '#52525b'; g.font = `18px ${FONT}`; g.fillText(it.note, x, y + CELL + 58, CELL) }
      })
      el.toBlob((b) => {
        if (dead) return
        if (!b) { setState('fail'); return }
        blob = URL.createObjectURL(b); setHref(blob); setState('ready')
      }, 'image/png')
    })().catch(() => { if (!dead) setState('fail') })
    return () => { dead = true; if (blob) URL.revokeObjectURL(blob) }
    // items приходит новым массивом на каждый рендер — сравниваем по содержимому (key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        {href ? (
          <a href={href} download={fileName} className="inline-flex min-h-9 items-center rounded-md bg-accent px-3 py-1.5 font-medium text-accent-ink hover:brightness-110">Скачать PNG</a>
        ) : (
          <span className="text-mute">{state === 'fail' ? 'Не получилось собрать лист: браузер не отдал одну из картинок.' : 'Собираю лист…'}</span>
        )}
        <span className="text-[12px] text-mute">Оригинал и все варианты с подписями — одной картинкой для показа.</span>
      </div>
      <div className="overflow-auto rounded-md border border-line bg-white">
        <canvas ref={canvas} className="block h-auto max-w-full" aria-label="Лист для показа" />
      </div>
    </div>
  )
}
