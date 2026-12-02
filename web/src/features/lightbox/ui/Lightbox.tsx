import { useCallback, useEffect, useRef, useState } from 'react'
import { formatBytes, formatDuration } from '@/shared/lib/format'
import { IconChevronsLeft, IconChevronsRight, IconClose, IconCompare } from '@/shared/ui/icons'
import { downloadName, fraction, keyOf, move, swipeKey } from '../lib/nav'
import { useLightbox } from '../model/store'

const btn = 'inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-white/25 bg-black/40 px-3 text-white hover:bg-white/15'

/**
 * Просмотр на весь экран. Картинка — по размеру экрана; ← → варианты, ↑ ↓ файлы, удержание пробела — оригинал
 * на месте варианта, «Шторка» — до/после прямо здесь, Esc — закрыть. Видео играет здесь же. На телефоне — смахивание.
 * Цвета не зависят от темы: вокруг фотографии всегда тёмное.
 */
export function Lightbox() {
  const { files, pos, isOpen, close, setPos } = useLightbox()
  const [hold, setHold] = useState(false)
  const [wipe, setWipe] = useState(false)
  const [frac, setFrac] = useState(0.5)
  const [copied, setCopied] = useState(false)
  const closeRef = useRef<HTMLButtonElement>(null)
  const swipe = useRef<{ x: number; y: number } | null>(null)

  const file = files[pos.file]
  const cand = file?.candidates[pos.cand]
  const orig = file?.candidates[0]
  const showOrig = hold && cand && orig && cand.id !== orig.id
  const shown = showOrig ? orig! : cand

  const go = useCallback((k: 'left' | 'right' | 'up' | 'down') => setPos(move(useLightbox.getState().pos, useLightbox.getState().files, k)), [setPos])

  useEffect(() => {
    if (!isOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); return }
      const k = keyOf(e.key)
      if (k) { e.preventDefault(); go(k); return }
      if (e.key === ' ') { e.preventDefault(); if (!e.repeat) setHold(true) }
    }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setHold(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { document.body.style.overflow = prevOverflow; window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); setHold(false) }
  }, [isOpen, close, go])

  // Соседние картинки подгружаем заранее: листать надо без паузы.
  useEffect(() => {
    if (!isOpen) return
    for (const k of ['left', 'right', 'up', 'down'] as const) {
      const p = move(pos, files, k)
      const u = files[p.file]?.candidates[p.cand]
      if (u && u.kind === 'image') new Image().src = u.url
    }
  }, [isOpen, pos, files])

  useEffect(() => { setCopied(false) }, [pos.file, pos.cand])
  if (!isOpen || !file || !cand || !shown) return null

  const canWipe = cand.kind === 'image' && !!orig && orig.id !== cand.id
  const wipeOn = wipe && canWipe
  const dims = cand.media?.width && cand.media.height ? `${cand.media.width} × ${cand.media.height}` : null
  const info = [dims, cand.media?.bytes != null ? formatBytes(cand.media.bytes) : null, cand.gpuSeconds != null ? `карта считала ${formatDuration(cand.gpuSeconds)}` : null].filter(Boolean).join(' · ')

  async function copy() {
    const text = cand!.path ?? ''
    try { await navigator.clipboard.writeText(text) } catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove()
    }
    setCopied(true)
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={`Просмотр: ${file.title}`} className="fixed inset-0 z-[60] flex flex-col bg-black text-white">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <div className="truncate font-medium">{file.title} <span className="text-white/60">· {showOrig ? 'оригинал (держу пробел)' : cand.label}</span></div>
          <div className="num text-[12px] text-white/60">файл {pos.file + 1} из {files.length} · вариант {pos.cand + 1} из {file.candidates.length}{info ? ` · ${info}` : ''}</div>
        </div>
        {canWipe && <button type="button" aria-pressed={wipeOn} onClick={() => setWipe((v) => !v)} className={`${btn} ${wipeOn ? '!border-[var(--accent)] !bg-[var(--accent)] !text-[var(--accent-ink)]' : ''}`}><IconCompare />Шторка</button>}
        <a href={shown.url} download={downloadName(shown.path, file.title, shown.url)} className={btn}>Скачать</a>
        <button ref={closeRef} type="button" onClick={close} aria-label="Закрыть" className={btn}><IconClose />Esc</button>
      </div>

      <div
        className="relative min-h-0 flex-1 touch-none select-none"
        onPointerDown={(e) => { if (e.pointerType === 'touch') swipe.current = { x: e.clientX, y: e.clientY } }}
        onPointerUp={(e) => {
          const s = swipe.current; swipe.current = null
          if (!s || wipeOn) return
          const k = swipeKey(e.clientX - s.x, e.clientY - s.y)
          if (k) go(k)
        }}
      >
        {shown.kind === 'video' ? (
          <video key={shown.id} src={shown.url} controls autoPlay loop playsInline className="absolute inset-0 size-full object-contain" />
        ) : wipeOn ? (
          <>
            <img src={orig!.url} alt={`${file.title}: оригинал`} draggable={false} className="absolute inset-0 size-full object-contain" />
            <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${frac * 100}%)` }}>
              <img src={cand.url} alt={`${file.title}: ${cand.label}`} draggable={false} className="size-full object-contain" />
            </div>
            <span className="pointer-events-none absolute left-3 top-3 rounded bg-black/65 px-2 py-0.5 text-[12px]">оригинал</span>
            <span className="pointer-events-none absolute right-3 top-3 rounded bg-black/65 px-2 py-0.5 text-[12px]">{cand.label}</span>
            <div
              role="separator" aria-orientation="vertical" aria-label="Граница шторки: тяни мышью или пальцем"
              className="absolute inset-y-0 z-10 w-11 -translate-x-1/2 cursor-ew-resize touch-none" style={{ left: `${frac * 100}%` }}
              onPointerDown={(e) => { e.stopPropagation(); e.currentTarget.setPointerCapture(e.pointerId) }}
              onPointerMove={(e) => {
                if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
                const r = e.currentTarget.parentElement!.getBoundingClientRect()
                setFrac(fraction(e.clientX, r.left, r.width))
              }}
            >
              <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]" />
              <div className="absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-[var(--accent)] bg-white text-[13px] font-bold text-zinc-900 shadow-lg">◂▸</div>
            </div>
          </>
        ) : (
          <img key={shown.id} src={shown.url} alt={`${file.title}: ${shown.label}`} draggable={false} className="absolute inset-0 size-full object-contain" />
        )}
        {!wipeOn && pos.cand > 0 && <button type="button" onClick={() => go('left')} aria-label="Предыдущий вариант" className="absolute left-2 top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/50 text-white hover:bg-white/20"><IconChevronsLeft /></button>}
        {!wipeOn && pos.cand < file.candidates.length - 1 && <button type="button" onClick={() => go('right')} aria-label="Следующий вариант" className="absolute right-2 top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/50 text-white hover:bg-white/20"><IconChevronsRight /></button>}
      </div>

      <div className="flex flex-col gap-2 px-3 py-2">
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Варианты файла">
          {file.candidates.map((c, i) => (
            <li key={c.id} className="shrink-0">
              <button type="button" onClick={() => setPos({ file: pos.file, cand: i })} aria-current={i === pos.cand} title={c.label}
                className={`block w-20 cursor-pointer overflow-hidden rounded border-2 text-left ${i === pos.cand ? 'border-[var(--accent)]' : 'border-transparent opacity-70 hover:opacity-100'}`}>
                {c.kind === 'video' ? <video src={`${c.url}#t=0.1`} muted preload="metadata" className="aspect-square w-full bg-black object-cover" /> : <img src={c.url} alt="" loading="lazy" className="aspect-square w-full object-cover" />}
                <span className="block truncate bg-black/60 px-1 text-[10px]">{c.label}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-white/70">
          {cand.path ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="num truncate" title={cand.path}>{cand.path}</span>
              <button type="button" onClick={() => void copy()} className="cursor-pointer rounded border border-white/25 px-2 py-0.5 text-white hover:bg-white/15">{copied ? 'скопировано' : 'скопировать'}</button>
            </span>
          ) : <span>оригинал: лежит среди загруженных</span>}
          <span className="hidden md:inline">← → вариант · ↑ ↓ файл · удержи пробел — оригинал · Esc — закрыть</span>
        </div>
      </div>
    </div>
  )
}
