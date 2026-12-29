import { useEffect, useState } from 'react'

/**
 * «До и после» на одной карточке: слева исходник, справа результат, черта едет за мышью — ни нажимать, ни тянуть не
 * надо. Без мыши черта стоит посередине. Нет исходника или он не открылся — просто результат.
 * Картинка не открылась вовсе — `onBroken`: экран покажет вместо неё значок.
 */
export function BeforeAfter({ before, after, kind, fit = 'cover', rest = 0.5, onBroken, className = '' }: {
  before: string | null; after: string; kind: 'image' | 'video'; fit?: 'cover' | 'contain'
  /** Где черта стоит, пока мыши нет: 0.5 — посередине; 0 — виден только результат. */
  rest?: number
  onBroken?: () => void; className?: string
}) {
  const [at, setAt] = useState(rest)
  const [noBefore, setNoBefore] = useState(false)
  useEffect(() => setNoBefore(false), [before])
  const cls = `absolute inset-0 size-full ${fit === 'cover' ? 'object-cover' : 'object-contain'}`
  const split = !!before && !noBefore
  const media = (src: string, onError?: () => void) => kind === 'video'
    ? <video src={`${src}#t=0.1`} muted playsInline preload="metadata" onError={onError} className={cls} />
    : <img src={src} alt="" loading="lazy" draggable={false} onError={onError} className={cls} />
  return (
    <span
      aria-hidden className={`relative block overflow-hidden ${className}`}
      onPointerMove={split ? (e) => { if (e.pointerType !== 'mouse') return; const r = e.currentTarget.getBoundingClientRect(); setAt(Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))) } : undefined}
      onPointerLeave={() => setAt(rest)}
    >
      {media(after, onBroken)}
      {split && at > 0 && (
        <>
          <span className="absolute inset-0 bg-raise" style={{ clipPath: `inset(0 ${(1 - at) * 100}% 0 0)` }}>{media(before!, () => setNoBefore(true))}</span>
          <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white/90 shadow" style={{ left: `${at * 100}%` }} />
        </>
      )}
    </span>
  )
}
