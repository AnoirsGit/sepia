import { useEffect, useRef, useState } from 'react'
import { IconChevronLeft, IconChevronRight, IconCompare } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { fraction, swipeKey, type LbKey } from '../lib/nav'
import type { LbCandidate } from '../model/store'
import type { Zoom } from '../model/useZoom'
import { ZoomBar } from './ZoomBar'

const tag = 'absolute top-2 max-w-[45%] truncate rounded-md bg-black/65 px-2 py-0.5 text-[12px] text-white'
const arrow = 'absolute top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/55 text-white transition-opacity hover:bg-black/80'
const wide = () => matchMedia('(min-width: 1024px)').matches

export const WipeButton = ({ on, onClick }: { on: boolean; onClick: () => void }) => (
  <button type="button" aria-pressed={on} onClick={onClick}
    className={`inline-flex min-h-[var(--ctl)] cursor-pointer items-center gap-2 whitespace-nowrap rounded-full border px-4 text-[13px] font-medium ${on ? 'border-white bg-white text-[#131517]' : 'border-white/25 bg-black/65 text-white hover:bg-black/85'}`}>
    <IconCompare />До / после
  </button>
)

interface Point { x: number; y: number }
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y)
/** Второе касание позже (мс) или дальше (пикселей) этого — уже не двойное. Палец лежит дольше `hold` — это не касание. */
const TAP = { ms: 250, px: 40, hold: 500 }

/**
 * Картинка на тёмном. Рамка — ровно по картинке, а не по всему месту: поэтому щелчок рядом с ней — это щелчок «мимо»,
 * а черта «до / после» ходит от края до края того, что от картинки видно.
 */
export function Stage({ title, cand, before, zoom, hold, wipe, chrome, prev, next, go, onWipe, onMiss, onTap }: {
  title: string; cand: LbCandidate; before: { url: string; path?: string | null } | null; zoom: Zoom
  hold: boolean; wipe: boolean
  chrome: boolean // на узком экране панели поверх картинки можно спрятать касанием
  prev: boolean; next: boolean
  go: (k: LbKey) => void; onWipe: () => void
  onMiss: () => void; onTap: () => void
}) {
  const [frac, setFrac] = useState(0.5)
  const fingers = useRef(new Map<number, Point>())
  const press = useRef({ x: 0, y: 0, at: 0, touch: false, moved: false, many: false, tapped: false })
  const tap = useRef<Point & { timer: number } | null>(null) // первое касание, пока ждём второе
  const missed = useRef(false) // нажали мимо картинки: закрываем, только если и отпустили там же
  const old = hold && before
  const wiping = wipe && !!before && !old
  const { frame, seen } = zoom
  const line = seen.left + frac * seen.width
  const onPicture = (t: EventTarget) => !!(t as Element).closest('[data-picture], button, a')
  const side = chrome ? '' : 'max-lg:pointer-events-none max-lg:opacity-0'
  // Пока приближено, поля не трогаем: спрятали панели касанием — картинка прыгнула бы из-под пальца.
  const fields = useRef(chrome)
  if (!zoom.close) fields.current = chrome
  useEffect(() => () => clearTimeout(tap.current?.timer), [])

  /** Касание на узком экране не закрывает, а прячет и возвращает панели: вокруг картинки места почти нет. */
  const click = (touch: boolean, miss: boolean) => { if (touch && !wide()) { if (!wiping) onTap() } else if (miss) onMiss() }
  /**
   * Касание картинки. Двойное узнаём сами и по отпущенному пальцу: «двойной щелчок» от пальца приходит не во всех
   * браузерах, а обычный сразу после смахивания Chrome теряет. Одиночное ждёт долю секунды — вдруг за ним второе.
   */
  const touched = (p: Point) => {
    const first = tap.current
    clearTimeout(first?.timer)
    tap.current = null
    if (first && apart(first, p) < TAP.px) zoom.toggle(p)
    else tap.current = { ...p, timer: window.setTimeout(() => { tap.current = null; click(true, false) }, TAP.ms) }
  }

  return (
    <div
      ref={zoom.outer}
      className={`absolute inset-0 touch-none select-none overflow-hidden lg:right-[376px] ${zoom.close ? 'cursor-grab active:cursor-grabbing' : ''}`}
      onPointerDown={(e) => {
        const p = { x: e.clientX, y: e.clientY }
        missed.current = !onPicture(e.target)
        if (e.isPrimary) { fingers.current.clear(); press.current = { ...p, at: e.timeStamp, touch: e.pointerType === 'touch', moved: false, many: false, tapped: false } } else press.current.many = true
        // Мышью за кнопку картинку не тащат, а пальцем по стрелке — смахивают: она у самого края, под большим пальцем.
        if (e.pointerType === 'touch' || (e.button === 0 && !(e.target as Element).closest('button, a'))) fingers.current.set(e.pointerId, p)
      }}
      onPointerMove={(e) => {
        const from = fingers.current.get(e.pointerId)
        if (!from) return
        const p = { x: e.clientX, y: e.clientY }
        const s = press.current
        if (!s.moved && (s.many || apart(p, s) > (s.touch ? 8 : 4))) s.moved = true
        // Указатель держим, только когда уже тащат: иначе щелчок пришёл бы не в картинку, а в область вокруг неё.
        if (s.moved && zoom.can && !e.currentTarget.hasPointerCapture(e.pointerId)) e.currentTarget.setPointerCapture(e.pointerId)
        fingers.current.set(e.pointerId, p)
        const other = [...fingers.current].find(([id]) => id !== e.pointerId)?.[1]
        if (other) {
          const [was, now] = [apart(from, other), apart(p, other)]
          zoom.pan((p.x - from.x) / 2, (p.y - from.y) / 2)
          if (was > 0 && now > 0) zoom.by(now / was, { x: (p.x + other.x) / 2, y: (p.y + other.y) / 2 })
        } else if (s.moved && zoom.close) zoom.pan(p.x - from.x, p.y - from.y)
      }}
      onPointerUp={(e) => {
        const s = press.current
        if (!fingers.current.delete(e.pointerId) || !s.touch || s.many) return
        const p = { x: e.clientX, y: e.clientY }
        if (s.moved) {
          const k = wiping || zoom.close ? null : swipeKey(p.x - s.x, p.y - s.y)
          if (k) { missed.current = false; go(k) }
        } else if (zoom.can && e.timeStamp - s.at < TAP.hold && !(e.target as Element).closest('button, a') && !(missed.current && wide())) {
          s.tapped = true
          touched(p)
        }
      }}
      onPointerCancel={(e) => fingers.current.delete(e.pointerId)}
      onClick={(e) => {
        const miss = missed.current && !onPicture(e.target)
        missed.current = false
        if ((e.target as Element).closest('button, a') || press.current.moved || press.current.tapped) return
        click(press.current.touch, miss)
      }}
      onDoubleClick={(e) => {
        if (press.current.touch || !(e.target as Element).closest('[data-picture]')) return
        zoom.toggle({ x: e.clientX, y: e.clientY })
      }}
    >
      <div className={`absolute inset-0 transition-[padding] duration-150 lg:p-4 ${fields.current ? 'max-lg:px-2 max-lg:pb-44 max-lg:pt-20 max-lg:[@media(max-height:520px)]:py-16' : ''}`}>
        <div ref={zoom.room} className="relative size-full">
          {zoom.ready && (
            <>
              <div data-picture className="absolute" style={{ ...frame, imageRendering: zoom.pixels ? 'pixelated' : undefined }}>
                {cand.kind === 'video' ? (
                  // Сам играет, но молча: звук — только по кнопке в плеере.
                  <SafeVideo key={old ? 'orig' : cand.id} src={old ? old.url : cand.url} path={old ? old.path : cand.path} controls autoPlay muted loop playsInline className="absolute inset-0 size-full object-contain" />
                ) : (
                  <>
                    {(wiping || old) && <SafeImg src={before!.url} alt={`${title}: оригинал`} path={before!.path} className="absolute inset-0 size-full" />}
                    {!old && (
                      <div className="absolute inset-0" style={wiping ? { clipPath: `inset(0 0 0 ${line - frame.left}px)` } : undefined}>
                        <SafeImg key={cand.id} src={cand.url} alt={`${title}: ${cand.label}`} path={cand.path} className="size-full" />
                      </div>
                    )}
                  </>
                )}
              </div>
              {(wiping || old) && (
                <div className="pointer-events-none absolute" style={seen}>
                  <span className={`${tag} left-2`}>до · оригинал</span>
                  {wiping && <span className={`${tag} right-2`}>после · {cand.label}</span>}
                </div>
              )}
              {/* Черта — во всю высоту картинки, а ручка — посередине видимого: приблизил — она остаётся под рукой */}
              {wiping && (
                <div
                  role="separator" aria-orientation="vertical" aria-label="Граница между «до» и «после»: тяни мышью или пальцем"
                  className="absolute z-10 w-11 -translate-x-1/2 cursor-ew-resize touch-none" style={{ left: line, top: frame.top, height: frame.height }}
                  onPointerDown={(e) => { e.stopPropagation(); missed.current = false; e.currentTarget.setPointerCapture(e.pointerId) }}
                  onPointerMove={(e) => {
                    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                    setFrac(fraction(e.clientX, e.currentTarget.parentElement!.getBoundingClientRect().left + seen.left, seen.width))
                  }}
                >
                  <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]" />
                  <div className="absolute left-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-[13px] font-bold text-zinc-900 shadow-lg" style={{ top: seen.top + seen.height / 2 - frame.top }}>◂▸</div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {!wiping && prev && <button type="button" onClick={() => go('left')} aria-label="Предыдущий вариант" className={`${arrow} left-2 lg:left-3 ${side}`}><IconChevronLeft size={22} /></button>}
      {!wiping && next && <button type="button" onClick={() => go('right')} aria-label="Следующий вариант" className={`${arrow} right-2 lg:right-3 ${side}`}><IconChevronRight size={22} /></button>}
      {cand.kind === 'image' && (
        <div className="absolute inset-x-0 bottom-3 z-20 mx-auto flex w-fit gap-2 max-lg:hidden">
          {before && <WipeButton on={wipe} onClick={onWipe} />}
          <ZoomBar zoom={zoom} />
        </div>
      )}
    </div>
  )
}
