import { useCallback, useEffect, useRef, useState } from 'react'
import { toggleStar } from '@/entities/run/model/store'
import { formatBytes, formatDuration } from '@/shared/lib/format'
import { IconChevronsLeft, IconChevronsRight, IconClose, IconCompare, IconDownload, IconStar } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { downloadName, fraction, keyOf, move, swipeKey } from '../lib/nav'
import { useLightbox } from '../model/store'

const btn = 'inline-flex min-h-10 cursor-pointer items-center gap-2 rounded-md border border-white/25 bg-black/50 px-3 text-white hover:bg-white/15'

/**
 * Просмотр на весь экран. Картинка — на всём экране, панели поверх неё. ← → варианты, ↑ ↓ все файлы прогона,
 * удержание пробела — оригинал на месте варианта, F — «лучший», «Шторка» — до/после здесь же, Esc — закрыть.
 * На телефоне тап по картинке прячет и возвращает панели; смахивание листает.
 * Цвета не зависят от темы: вокруг фотографии всегда тёмное.
 */
export function Lightbox() {
  const { files, pos, isOpen, close, setPos } = useLightbox()
  const [hold, setHold] = useState(false)
  const [wipe, setWipe] = useState(false)
  const [frac, setFrac] = useState(0.5)
  const [copied, setCopied] = useState(false)
  const [chrome, setChrome] = useState(true) // панели: на телефоне их можно спрятать тапом
  const closeRef = useRef<HTMLButtonElement>(null)
  const touch = useRef<{ x: number; y: number } | null>(null)

  const file = files[pos.file]
  const cand = file?.candidates[pos.cand]
  const orig = file?.candidates[0]
  const showOrig = hold && cand && orig && cand.id !== orig.id
  const shown = showOrig ? orig! : cand

  const go = useCallback((k: 'left' | 'right' | 'up' | 'down') => setPos(move(useLightbox.getState().pos, useLightbox.getState().files, k)), [setPos])

  /** Отметка «лучший»: сразу и в просмотре, и в ленте. */
  const star = useCallback(async () => {
    const st = useLightbox.getState()
    const c = st.files[st.pos.file]?.candidates[st.pos.cand]
    if (!c?.star) return
    const { runId, seq } = c.star
    const next = await toggleStar(runId, seq)
    useLightbox.setState((s) => ({ files: s.files.map((f) => ({ ...f, candidates: f.candidates.map((x) => (x.star?.runId === runId && x.star.seq === seq ? { ...x, star: { ...x.star, starred: next } } : x)) })) }))
  }, [])

  useEffect(() => {
    if (!isOpen) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    setChrome(true)
    closeRef.current?.focus()
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); return }
      const k = keyOf(e.key)
      if (k) { e.preventDefault(); go(k); return }
      if (e.key === ' ') { e.preventDefault(); if (!e.repeat) setHold(true); return }
      if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') { e.preventDefault(); void star() }
    }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setHold(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { document.body.style.overflow = prevOverflow; window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); setHold(false) }
  }, [isOpen, close, go, star])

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
  const info = [dims, cand.media?.bytes != null ? formatBytes(cand.media.bytes) : null, cand.gpuSeconds != null ? `видеокарта: ${formatDuration(cand.gpuSeconds)}` : null].filter(Boolean).join(' · ')
  const starred = !!cand.star?.starred
  // Панели прячутся только на телефоне (тап); на компьютере они всегда на месте.
  const bars = chrome ? '' : 'max-md:pointer-events-none max-md:opacity-0'
  const pad = chrome ? 'pt-20 pb-36 md:pt-24 md:pb-36' : 'max-md:p-0 md:pt-24 md:pb-36'

  async function copy() {
    const text = cand!.path ?? ''
    try { await navigator.clipboard.writeText(text) } catch {
      const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); t.remove()
    }
    setCopied(true)
  }

  return (
    <div role="dialog" aria-modal="true" aria-label={`Просмотр: ${file.title}`} className="fixed inset-0 z-[60] bg-black text-white">
      {/* Картинка — на всём экране, панели лежат поверх */}
      <div
        className="absolute inset-0 touch-none select-none"
        onPointerDown={(e) => { if (e.pointerType === 'touch') touch.current = { x: e.clientX, y: e.clientY } }}
        onPointerUp={(e) => {
          const s = touch.current; touch.current = null
          if (!s || wipeOn) return
          const dx = e.clientX - s.x
          const dy = e.clientY - s.y
          const k = swipeKey(dx, dy)
          if (k) go(k)
          else if (Math.hypot(dx, dy) < 10) setChrome((v) => !v) // тап
        }}
      >
        <div className={`absolute inset-0 transition-[padding] duration-150 ${pad}`}>
          <div className="relative size-full">
            {shown.kind === 'video' ? (
              <SafeVideo key={shown.id} src={shown.url} path={shown.path} controls autoPlay loop playsInline className="absolute inset-0 size-full object-contain" />
            ) : wipeOn ? (
              <>
                <SafeImg src={orig!.url} alt={`${file.title}: оригинал`} path={orig!.path} className="absolute inset-0 size-full" />
                <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${frac * 100}%)` }}>
                  <SafeImg src={cand.url} alt={`${file.title}: ${cand.label}`} path={cand.path} className="size-full" />
                </div>
                <span className="pointer-events-none absolute left-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[12px]">оригинал</span>
                <span className="pointer-events-none absolute right-2 top-2 rounded bg-black/65 px-2 py-0.5 text-[12px]">{cand.label}</span>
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
              <SafeImg key={shown.id} src={shown.url} alt={`${file.title}: ${shown.label}`} path={shown.path} className="absolute inset-0 size-full" />
            )}
          </div>
        </div>
        {!wipeOn && pos.cand > 0 && <button type="button" onClick={() => go('left')} aria-label="Предыдущий вариант" className={`absolute left-2 top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/50 text-white hover:bg-white/20 ${bars}`}><IconChevronsLeft /></button>}
        {!wipeOn && pos.cand < file.candidates.length - 1 && <button type="button" onClick={() => go('right')} aria-label="Следующий вариант" className={`absolute right-2 top-1/2 grid size-11 -translate-y-1/2 cursor-pointer place-items-center rounded-full bg-black/50 text-white hover:bg-white/20 ${bars}`}><IconChevronsRight /></button>}
      </div>

      <div className={`absolute inset-x-0 top-0 flex flex-wrap items-center gap-2 bg-gradient-to-b from-black/85 to-transparent px-3 pb-6 pt-2 transition-opacity ${bars}`}>
        <div className="min-w-0 basis-full sm:basis-0 sm:flex-1">
          <div className="truncate font-medium">{file.title} <span className="text-white/60">· {showOrig ? 'оригинал (держу пробел)' : cand.label}</span></div>
          <div className="text-[12px] text-white/60">файл {pos.file + 1} из {files.length} · вариант {pos.cand + 1} из {file.candidates.length}{info ? ` · ${info}` : ''}</div>
        </div>
        {cand.star && <button type="button" aria-label="Лучший (F)" aria-pressed={starred} onClick={() => void star()} className={`${btn} ${starred ? '!border-st-cancelling !text-st-cancelling' : ''}`}><IconStar filled={starred} /><span className="hidden sm:inline">{starred ? 'лучший' : 'отметить'}</span></button>}
        {canWipe && <button type="button" aria-label="Шторка" aria-pressed={wipeOn} onClick={() => setWipe((v) => !v)} className={`${btn} ${wipeOn ? '!border-[var(--accent)] !bg-[var(--accent)] !text-[var(--accent-ink)]' : ''}`}><IconCompare /><span className="hidden sm:inline">Шторка</span></button>}
        <a href={shown.url} download={downloadName(shown.path, file.title, shown.url)} aria-label="Скачать" className={btn}><IconDownload /><span className="hidden sm:inline">Скачать</span></a>
        <button ref={closeRef} type="button" onClick={close} aria-label="Закрыть" className={btn}><IconClose /><span className="hidden sm:inline">Esc</span></button>
      </div>

      <div className={`absolute inset-x-0 bottom-0 flex flex-col gap-2 bg-gradient-to-t from-black/90 to-transparent px-3 pb-3 pt-8 transition-opacity ${bars}`}>
        <ul className="flex gap-2 overflow-x-auto pb-1" aria-label="Варианты файла">
          {file.candidates.map((c, i) => (
            <li key={c.id} className="shrink-0">
              <button type="button" onClick={() => setPos({ file: pos.file, cand: i })} aria-current={i === pos.cand} title={c.label}
                className={`block w-20 cursor-pointer overflow-hidden rounded border-2 text-left ${i === pos.cand ? 'border-[var(--accent)]' : 'border-transparent opacity-70 hover:opacity-100'}`}>
                {c.kind === 'video' ? <video src={`${c.url}#t=0.1`} muted preload="metadata" className="aspect-square w-full bg-black object-cover" /> : <img src={c.url} alt="" loading="lazy" className="aspect-square w-full bg-zinc-900 object-cover" />}
                <span className="block truncate bg-black/60 px-1 text-[10px]">{c.label}{c.star?.starred ? ' ★' : ''}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px] text-white/70">
          {cand.path ? (
            <span className="flex min-w-0 items-center gap-2">
              <span className="truncate font-mono" title={cand.path}>{cand.path}</span>
              <button type="button" onClick={() => void copy()} className="cursor-pointer rounded border border-white/25 px-2 py-0.5 text-white hover:bg-white/15">{copied ? 'скопировано' : 'скопировать'}</button>
            </span>
          ) : <span>оригинал: лежит среди загруженных</span>}
          <span className="hidden md:inline">← → вариант · ↑ ↓ все файлы прогона ({files.length}) · F — лучший · удержи пробел — оригинал · Esc — закрыть</span>
        </div>
      </div>
    </div>
  )
}
