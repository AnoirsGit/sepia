import { useRef, useState, type CSSProperties } from 'react'
import { IconChevronLeft, IconChevronRight, IconCompare } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { fraction, swipeKey, type LbKey } from '../lib/nav'
import type { Size } from '../lib/stepInfo'
import type { LbCandidate } from '../model/store'

const tag = 'pointer-events-none absolute top-2 max-w-[45%] truncate rounded-md bg-black/65 px-2 py-0.5 text-[12px] text-white'
const arrow = 'absolute top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/55 text-white transition-opacity hover:bg-black/80'

export const WipeButton = ({ on, onClick, className = '' }: { on: boolean; onClick: () => void; className?: string }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={`inline-flex min-h-[var(--ctl)] cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[13px] font-medium ${on ? 'border-white bg-white text-[#131517]' : 'border-white/25 bg-black/65 text-white hover:bg-black/85'} ${className}`}>
    <IconCompare />До / после
  </button>
)

/**
 * Картинка на тёмном. Рамка — ровно по картинке, а не по всему месту: поэтому щелчок рядом с ней — это щелчок «мимо»,
 * а черта «до / после» ходит от края до края самой картинки.
 */
export function Stage({ title, cand, before, size, hold, wipe, chrome, prev, next, go, onWipe, onMiss, onTap }: {
  title: string; cand: LbCandidate; before: { url: string; path?: string | null } | null; size: Size | null
  hold: boolean; wipe: boolean
  chrome: boolean // на узком экране панели поверх картинки можно спрятать касанием
  prev: boolean; next: boolean
  go: (k: LbKey) => void; onWipe: () => void
  onMiss: () => void; onTap: () => void
}) {
  const [frac, setFrac] = useState(0.5)
  const touch = useRef<{ x: number; y: number } | null>(null)
  const missed = useRef(false) // нажали мимо картинки: закрываем, только если и отпустили там же
  const old = hold && before
  const wiping = wipe && !!before && !old
  const onPicture = (t: EventTarget) => !!(t as Element).closest('[data-picture], button, a')
  const frame: CSSProperties = size ? { aspectRatio: `${size.width} / ${size.height}`, width: `min(100cqw, ${(size.width / size.height) * 100}cqh)` } : { width: '100cqw', height: '100cqh' }
  const side = chrome ? '' : 'max-lg:pointer-events-none max-lg:opacity-0'

  return (
    <div
      className="absolute inset-0 touch-none select-none lg:right-[376px]"
      onPointerDown={(e) => { missed.current = !onPicture(e.target); touch.current = e.pointerType === 'touch' ? { x: e.clientX, y: e.clientY } : null }}
      onPointerUp={(e) => {
        const s = touch.current
        touch.current = null
        const k = s && !wiping ? swipeKey(e.clientX - s.x, e.clientY - s.y) : null
        if (k) { missed.current = false; go(k) }
      }}
      onClick={(e) => {
        const miss = missed.current && !onPicture(e.target)
        missed.current = false
        if ((e.target as Element).closest('button, a')) return
        // На узком экране вокруг картинки места почти нет: касание не закрывает, а прячет и возвращает панели.
        if ((e.nativeEvent as PointerEvent).pointerType === 'touch' && !matchMedia('(min-width: 1024px)').matches) { if (!wiping) onTap() } else if (miss) onMiss()
      }}
    >
      <div className={`absolute inset-0 transition-[padding] duration-150 lg:p-4 ${chrome ? 'max-lg:px-2 max-lg:pb-44 max-lg:pt-20 max-lg:[@media(max-height:520px)]:py-16' : ''}`}>
        <div className="grid size-full place-items-center" style={{ containerType: 'size' }}>
          <div data-picture className="group relative" style={frame}>
            {cand.kind === 'video' ? (
              // Сам играет, но молча: звук — только по кнопке в плеере.
              <SafeVideo key={old ? 'orig' : cand.id} src={old ? old.url : cand.url} path={old ? old.path : cand.path} controls autoPlay muted loop playsInline className="absolute inset-0 size-full object-contain" />
            ) : (
              <>
                {(wiping || old) && <SafeImg src={before!.url} alt={`${title}: оригинал`} path={before!.path} className="absolute inset-0 size-full" />}
                {!old && (
                  <div className="absolute inset-0" style={wiping ? { clipPath: `inset(0 0 0 ${frac * 100}%)` } : undefined}>
                    <SafeImg key={cand.id} src={cand.url} alt={`${title}: ${cand.label}`} path={cand.path} className="size-full" />
                  </div>
                )}
              </>
            )}
            {(wiping || old) && <span className={`${tag} left-2`}>до · оригинал</span>}
            {wiping && (
              <>
                <span className={`${tag} right-2`}>после · {cand.label}</span>
                <div
                  role="separator" aria-orientation="vertical" aria-label="Граница между «до» и «после»: тяни мышью или пальцем"
                  className="absolute inset-y-0 z-10 w-11 -translate-x-1/2 cursor-ew-resize touch-none" style={{ left: `${frac * 100}%` }}
                  onPointerDown={(e) => { e.stopPropagation(); missed.current = false; e.currentTarget.setPointerCapture(e.pointerId) }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                    const r = e.currentTarget.parentElement!.getBoundingClientRect()
                    setFrac(fraction(e.clientX, r.left, r.width))
                  }}
                >
                  <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]" />
                  <div className="absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-[13px] font-bold text-zinc-900 shadow-lg">◂▸</div>
                </div>
              </>
            )}
            {before && cand.kind === 'image' && <WipeButton on={wipe} onClick={onWipe} className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 max-lg:hidden" />}
          </div>
        </div>
      </div>
      {!wiping && prev && <button type="button" onClick={() => go('left')} aria-label="Предыдущий вариант" className={`${arrow} left-2 lg:left-3 ${side}`}><IconChevronLeft size={22} /></button>}
      {!wiping && next && <button type="button" onClick={() => go('right')} aria-label="Следующий вариант" className={`${arrow} right-2 lg:right-3 ${side}`}><IconChevronRight size={22} /></button>}
    </div>
  )
}
