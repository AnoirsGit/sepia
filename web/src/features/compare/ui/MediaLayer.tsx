import { clampPan, drawScale, type Size, type View } from '@/shared/lib/zoom'
import type { Candidate } from '../lib/files'

interface Props {
  cand: Candidate
  slot: string // ключ для регистрации ролика: 'a', 'b' или 'g-<вариант>'
  box: Size
  content: Size
  view: View
  audible: boolean
  hidden?: boolean
  register: (key: string, el: HTMLVideoElement | null) => void
  onSize: (id: string, s: Size) => void
}

/**
 * Одна сторона в окне. Рисуется в «опорном» размере (одинаковом у обеих сторон) и общим преобразованием
 * (сдвиг + масштаб из View), поэтому подвинул одну — подвинулась вторая, а размеры на экране равны.
 */
export function MediaLayer({ cand, slot, box, content, view, audible, hidden, register, onSize }: Props) {
  const v = clampPan(view, box, content)
  const s = drawScale(box, content, v.zoom)
  const style = {
    width: content.w, height: content.h,
    transform: `translate(-50%, -50%) translate(${v.x}px, ${v.y}px) scale(${s})`,
    // Вблизи показываем настоящие пиксели, а не размытую интерполяцию — разницу между моделями видно именно там.
    imageRendering: s >= 2 ? ('pixelated' as const) : ('auto' as const),
    visibility: hidden ? ('hidden' as const) : ('visible' as const),
  }
  return (
    <div className="pointer-events-none absolute left-1/2 top-1/2 origin-center will-change-transform" style={style}>
      {cand.kind === 'video' ? (
        <video
          ref={(el) => register(slot, el)} src={cand.url} muted={!audible} loop playsInline preload="auto"
          onLoadedMetadata={(e) => onSize(cand.id, { w: e.currentTarget.videoWidth, h: e.currentTarget.videoHeight })}
          className="size-full select-none object-contain" style={{ imageRendering: style.imageRendering }}
        />
      ) : (
        <img
          src={cand.url} alt={cand.label} draggable={false}
          onLoad={(e) => onSize(cand.id, { w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
          className="size-full select-none object-contain" style={{ imageRendering: style.imageRendering }}
        />
      )}
    </div>
  )
}
