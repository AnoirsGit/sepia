import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Candidate } from '../lib/files'
import { ORIGINAL_ID } from '../lib/files'
import { keyAction } from '../lib/keys'
import {
  FIT, gridColumns, panBy, percentOf, referenceSize, viewAt100, wipeFraction, zoomAt, type Size, type View,
} from '../lib/view'
import { formatBytes, formatDuration } from '@/shared/lib/format'
import { IconStar } from '@/shared/ui/icons'
import { MediaLayer } from './MediaLayer'
import { Pane } from './Pane'
import { Transport, type AudioSide } from './Transport'
import { useElementSize } from './useElementSize'
import { useVideoSync } from './useVideoSync'

export type Mode = 'wipe' | 'side' | 'blink' | 'grid'
const MODES: Array<{ id: Mode; label: string }> = [
  { id: 'wipe', label: 'Шторка' }, { id: 'side', label: 'Рядом' }, { id: 'blink', label: 'Мигание' }, { id: 'grid', label: 'Сетка' },
]

interface Props {
  candidates: Candidate[]
  aId: string
  bId: string
  /** Есть — показываем выбор сторон А и Б (режим «по прогону»). */
  onPick?: (side: 'a' | 'b', id: string) => void
  /** Сменился файл — взгляд сбрасывается «по размеру». */
  fileKey: string
  starred?: string | null
  onStar?: (id: string) => void
  onNav?: (dir: 1 | -1) => void
  /** Подписи сторон в свободном режиме («До» / «После»). */
  sideLabels?: [string, string]
  /** «На весь экран»: страница открывает просмотр всех вариантов файла. */
  onFull?: () => void
}

const seg = (on: boolean) =>
  `min-h-9 cursor-pointer px-3 py-1.5 ${on ? 'bg-accent text-accent-ink font-medium' : 'text-mute hover:bg-raise hover:text-ink'}`
const ghost = 'min-h-9 cursor-pointer rounded-md border border-line px-2.5 py-1.5 text-ink hover:bg-raise'
// После щелчка мышью снимаем фокус с кнопки, иначе пробел («мигнуть») нажимал бы её, а не мигал.
const unfocus = (e: React.MouseEvent<HTMLElement>) => { if (e.detail > 0) e.currentTarget.blur() }

export function CompareViewer({ candidates, aId, bId, onPick, fileKey, starred, onStar, onNav, sideLabels, onFull }: Props) {
  const [mode, setMode] = useState<Mode>('wipe')
  const [view, setView] = useState<View>(FIT)
  const [frac, setFrac] = useState(0.5)
  const [showB, setShowB] = useState(false)
  const [audio, setAudio] = useState<AudioSide>('b')
  const [help, setHelp] = useState(false)
  const [measured, setMeasured] = useState<Record<string, Size>>({})
  const [paneBox, setPaneBox] = useState<Size>({ w: 0, h: 0 })

  const a = candidates.find((c) => c.id === aId) ?? candidates[0]!
  const b = candidates.find((c) => c.id === bId) ?? candidates[1] ?? a
  const sizeOf = useCallback((c: Candidate): Size | null => {
    const m = measured[c.id]
    if (m && m.w > 0) return m
    return c.media?.width && c.media.height ? { w: c.media.width, h: c.media.height } : null
  }, [measured])
  const content = useMemo(
    () => (mode === 'grid' ? candidates.map(sizeOf).reduce<Size | null>((m, s) => (s && (!m || s.w * s.h > m.w * m.h) ? s : m), null) ?? { w: 1, h: 1 } : referenceSize(sizeOf(a), sizeOf(b))),
    [mode, candidates, a, b, sizeOf],
  )

  // Новый файл — взгляд заново «по размеру».
  useEffect(() => { setView(FIT); setShowB(false) }, [fileKey])
  const onSize = useCallback((id: string, s: Size) => setMeasured((m) => (m[id]?.w === s.w && m[id]?.h === s.h ? m : { ...m, [id]: s })), [])

  const audibleSlot = audio === 'off' ? null : mode === 'blink' ? (showB ? 'b' : 'a') : audio
  const audibleCand = audio === 'a' ? a : audio === 'b' ? b : null
  const audibleKey = mode === 'grid' ? (audibleCand ? `g-${audibleCand.id}` : null) : audibleSlot
  // Шаг по кадру — по настоящей частоте кадров ролика, если её удалось прочитать; иначе 24.
  const fps = ([audibleCand, a, b].find((c) => c?.kind === 'video' && c.media?.fps)?.media?.fps) ?? 24
  const sync = useVideoSync(audibleKey, fps)
  const hasVideo = (mode === 'grid' ? candidates : [a, b]).some((c) => c.kind === 'video')

  const pan = useCallback((dx: number, dy: number, box: Size) => setView((v) => panBy(v, dx, dy, box, content)), [content])
  const zoom = useCallback((f: number, anchor: { x: number; y: number }, box: Size) => setView((v) => zoomAt(v, f, anchor, box, content)), [content])
  const toggleZoom = useCallback((box: Size) => setView((v) => (v.zoom > 1.01 ? FIT : viewAt100(v, box, content))), [content])
  const centerZoom = (f: number) => zoom(f, { x: 0, y: 0 }, paneBox)
  const atFit = view.zoom <= 1.01

  // Клавиши (docs/ui.md §5). Поля ввода и списки клавиши не забирают.
  const keysRef = useRef({ candidates, onPick, onNav, sync, paneBox, mode })
  keysRef.current = { candidates, onPick, onNav, sync, paneBox, mode }
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      if (t.closest('input, select, textarea') || (t.closest('button') && (e.key === ' ' || e.key === 'Enter'))) return
      const act = keyAction(e)
      if (!act) return
      const k = keysRef.current
      const variants = k.candidates.filter((c) => c.starrable)
      switch (act.type) {
        case 'variant': { const c = variants[act.index]; if (c && k.onPick) k.onPick('b', c.id); break }
        case 'original': k.onPick?.('a', ORIGINAL_ID); break
        case 'blink': if (e.repeat) { e.preventDefault(); return } setMode('blink'); setShowB(true); break
        case 'prev': k.onNav?.(-1); break
        case 'next': k.onNav?.(1); break
        case 'zoomIn': zoom(1.25, { x: 0, y: 0 }, k.paneBox); break
        case 'zoomOut': zoom(0.8, { x: 0, y: 0 }, k.paneBox); break
        case 'fit': setView(FIT); break
        case 'help': setHelp((h) => !h); break
        case 'play': k.sync.toggle(); break
        case 'step': k.sync.step(act.dir); break
      }
      e.preventDefault()
    }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setShowB(false) }
    window.addEventListener('keydown', down)
    window.addEventListener('keyup', up)
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up) }
  }, [zoom])

  const layer = (cand: Candidate, slot: string, box: Size, hidden = false) => (
    <MediaLayer
      key={slot} cand={cand} slot={slot} box={box} content={content} view={view} hidden={hidden}
      audible={mode === 'grid' ? slot === audibleKey : slot === audibleSlot}
      register={sync.register} onSize={onSize}
    />
  )
  const paneProps = { onPan: pan, onZoom: zoom, onToggleZoom: toggleZoom, atFit, onSwipe: onNav, onBox: setPaneBox }
  const tall = 'h-[56vh] min-h-72 md:h-[min(68vh,680px)]'
  const lab = (i: 0 | 1, c: Candidate) => (sideLabels ? `${sideLabels[i]} · ${c.label}` : `${i === 0 ? 'А' : 'Б'} · ${c.label}`)

  return (
    <div className="flex flex-col gap-3">
      {/* Панель: способы смотреть, масштаб, подсказка */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex overflow-hidden rounded-md border border-line" role="group" aria-label="Способ смотреть">
          {MODES.map((m) => <button key={m.id} type="button" aria-pressed={mode === m.id} className={seg(mode === m.id)} onClick={(e) => { setMode(m.id); unfocus(e) }}>{m.label}</button>)}
        </div>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <span className="num min-w-12 text-right text-mute" aria-label="Масштаб">{percentOf(view, paneBox, content)}%</span>
          <button type="button" className={ghost} onClick={(e) => { setView((v) => viewAt100(v, paneBox, content)); unfocus(e) }}>100%</button>
          <button type="button" className={ghost} onClick={(e) => { setView(FIT); unfocus(e) }}>По размеру</button>
          <button type="button" className={ghost} onClick={(e) => { centerZoom(1.25); unfocus(e) }} aria-label="Приблизить">＋</button>
          <button type="button" className={ghost} onClick={(e) => { centerZoom(0.8); unfocus(e) }} aria-label="Отдалить">−</button>
          {onFull && <button type="button" className={ghost} onClick={(e) => { onFull(); unfocus(e) }}>На весь экран</button>}
          <button type="button" className={ghost} aria-expanded={help} aria-label="Клавиши" onClick={(e) => { setHelp((h) => !h); unfocus(e) }}>?</button>
        </div>
      </div>
      {help && <Legend />}

      {onPick && <div className="hidden md:block"><SidePickers candidates={candidates} aId={a.id} bId={b.id} onPick={onPick} starred={starred} /></div>}

      {/* Сцена */}
      {mode === 'wipe' && (
        <Pane {...paneProps} className={tall} label="Шторка: слева сторона А, справа Б">
          {(box) => {
            const x = frac * box.w
            return (
              <>
                {layer(a, 'a', box)}
                <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${x}px)` }}>{layer(b, 'b', box)}</div>
                <Tag side="А" text={lab(0, a)} className="left-2 top-2" />
                <Tag side="Б" text={lab(1, b)} className="right-2 top-2" />
                <WipeHandle x={x} onMove={(clientX, left, width) => setFrac(wipeFraction(clientX, left, width))} />
              </>
            )
          }}
        </Pane>
      )}
      {mode === 'side' && (
        <div className={`grid grid-cols-2 gap-1 ${tall}`}>
          <Pane {...paneProps} className="h-full" label="Сторона А">{(box) => <>{layer(a, 'a', box)}<Tag side="А" text={lab(0, a)} className="left-2 top-2" /></>}</Pane>
          <Pane {...paneProps} onBox={undefined} className="h-full" label="Сторона Б">{(box) => <>{layer(b, 'b', box)}<Tag side="Б" text={lab(1, b)} className="left-2 top-2" /></>}</Pane>
        </div>
      )}
      {mode === 'blink' && (
        <Pane {...paneProps} className={tall} label="Мигание: пробел меняет сторону">
          {(box) => (
            <>
              {layer(a, 'a', box, showB)}
              {layer(b, 'b', box, !showB)}
              <Tag side={showB ? 'Б' : 'А'} text={showB ? lab(1, b) : lab(0, a)} className="left-2 top-2" />
            </>
          )}
        </Pane>
      )}
      {mode === 'grid' && <Grid candidates={candidates} content={content} layer={layer} paneProps={paneProps} starred={starred} onStar={onStar} infoOf={(c) => describe(c, sizeOf(c))} />}

      {/* Подписи под сторонами */}
      {mode !== 'grid' && (
        <div className="grid gap-2 sm:grid-cols-2">
          {([a, b] as const).map((c, i) => (
            <div key={i} className="flex items-start gap-2 rounded-md border border-line bg-panel px-3 py-2">
              <span className="mt-0.5 grid size-5 shrink-0 place-items-center rounded bg-accent text-[11px] font-bold text-accent-ink">{sideLabels ? (i === 0 ? 'До' : 'П') : i === 0 ? 'А' : 'Б'}</span>
              <div className="min-w-0 flex-1">
                <div className="truncate font-medium">{c.label}</div>
                <div className="num text-[12px] text-mute">{describe(c, sizeOf(c))}</div>
              </div>
              {onStar && c.starrable && <StarButton on={starred === c.id} onClick={() => onStar(c.id)} />}
            </div>
          ))}
        </div>
      )}

      {hasVideo && <Transport sync={sync} audio={audio} onAudio={setAudio} />}

      {mode === 'blink' && (
        <button
          type="button" className={`${ghost} md:hidden`} onPointerDown={() => setShowB(true)} onPointerUp={() => setShowB(false)} onPointerLeave={() => setShowB(false)}
        >
          Удерживай, чтобы увидеть Б
        </button>
      )}

      {onPick && <div className="md:hidden"><SidePickers candidates={candidates} aId={a.id} bId={b.id} onPick={onPick} starred={starred} phone /></div>}
    </div>
  )
}

/** «3072 × 3072 · 11 МБ · карта считала 8 с» — всё, что известно про сторону. */
export function describe(c: Candidate, measured: Size | null): string {
  const parts: string[] = []
  const w = measured?.w ?? c.media?.width
  const h = measured?.h ?? c.media?.height
  if (w && h) parts.push(`${w} × ${h}`)
  if (c.media?.bytes != null) parts.push(formatBytes(c.media.bytes))
  if (c.gpuSeconds != null) parts.push(`карта считала ${formatDuration(c.gpuSeconds)}`)
  return parts.length ? parts.join(' · ') : '—'
}

function Tag({ side, text, className }: { side: string; text: string; className: string }) {
  return (
    <span className={`pointer-events-none absolute ${className} z-10 flex max-w-[92%] items-center gap-1.5 rounded bg-black/65 px-1.5 py-0.5 text-[12px] text-white`}>
      <b className="rounded bg-white/90 px-1 text-black">{side}</b><span className="truncate">{text}</span>
    </span>
  )
}

/** Граница шторки: видна и на светлой, и на тёмной картинке (белая линия с тёмной обводкой), берётся мышью и пальцем. */
function WipeHandle({ x, onMove }: { x: number; onMove: (clientX: number, left: number, width: number) => void }) {
  const drag = useRef(false)
  const move = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return
    const r = e.currentTarget.parentElement!.getBoundingClientRect()
    onMove(e.clientX, r.left, r.width)
  }
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label="Граница шторки: тяни мышью или пальцем"
      className="absolute inset-y-0 z-20 w-11 -translate-x-1/2 cursor-ew-resize touch-none"
      style={{ left: x }}
      onPointerDown={(e) => { e.stopPropagation(); drag.current = true; e.currentTarget.setPointerCapture(e.pointerId) }}
      onPointerMove={move}
      onPointerUp={(e) => { e.stopPropagation(); drag.current = false }}
      onPointerCancel={() => { drag.current = false }}
    >
      <div className="absolute inset-y-0 left-1/2 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.55)]" />
      <div className="absolute left-1/2 top-1/2 grid size-9 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-accent bg-white text-[13px] font-bold text-zinc-900 shadow-lg">◂▸</div>
    </div>
  )
}

function SidePickers({ candidates, aId, bId, onPick, starred, phone }: { candidates: Candidate[]; aId: string; bId: string; onPick: (s: 'a' | 'b', id: string) => void; starred?: string | null; phone?: boolean }) {
  const chip = (on: boolean) => `min-h-9 cursor-pointer whitespace-nowrap rounded-full border px-3 py-1 ${on ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line text-mute hover:bg-raise hover:text-ink'}`
  const row = (side: 'a' | 'b', id: string, list: Candidate[]) => (
    <div className="flex items-center gap-2">
      <span className="w-6 shrink-0 text-[12px] font-semibold uppercase text-mute">{side === 'a' ? 'А' : 'Б'}</span>
      <div className="flex gap-1.5 overflow-x-auto pb-1" role="group" aria-label={`Сторона ${side === 'a' ? 'А' : 'Б'}`}>
        {list.map((c) => (
          <button key={c.id} type="button" aria-pressed={id === c.id} className={chip(id === c.id)} onClick={(e) => { onPick(side, c.id); unfocus(e) }}>
            {c.starrable && <span className="num mr-1 text-[11px] opacity-60">{candidates.filter((x) => x.starrable).indexOf(c) + 1}</span>}{c.label}{starred === c.id && <span className="ml-1 text-st-cancelling">★</span>}
          </button>
        ))}
      </div>
    </div>
  )
  // На телефоне — лента вариантов под картинкой, главное — сторона Б; оригинал на А остаётся по умолчанию.
  return <div className="flex flex-col gap-1">{phone ? row('b', bId, candidates.filter((c) => c.starrable)) : <>{row('a', aId, candidates)}{row('b', bId, candidates)}</>}{phone && row('a', aId, candidates.slice(0, 1).concat(candidates.filter((c) => c.starrable && c.id !== bId)))}</div>
}

export function StarButton({ on, onClick }: { on: boolean; onClick: () => void }) {
  return (
    <button type="button" onClick={(e) => { onClick(); unfocus(e) }} aria-pressed={on} title="Этот лучше"
      className={`inline-flex min-h-8 cursor-pointer items-center gap-1 rounded-md border px-2 text-[12px] ${on ? 'border-st-cancelling text-st-cancelling' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>
      <IconStar filled={on} />{on ? 'лучший' : 'этот лучше'}
    </button>
  )
}

function Grid({ candidates, content, layer, paneProps, starred, onStar, infoOf }: {
  candidates: Candidate[]; content: Size; layer: (c: Candidate, slot: string, box: Size, hidden?: boolean) => React.ReactNode
  paneProps: Omit<React.ComponentProps<typeof Pane>, 'children'>; starred?: string | null; onStar?: (id: string) => void; infoOf: (c: Candidate) => string
}) {
  const [ref, size] = useElementSize<HTMLDivElement>()
  const cols = gridColumns(candidates.length, size.w)
  return (
    <div ref={ref} className="grid gap-2" style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}>
      {candidates.map((c) => (
        <figure key={c.id} className="m-0 flex flex-col gap-1">
          <div style={{ aspectRatio: `${content.w} / ${content.h}` }}>
            <Pane {...paneProps} onBox={undefined} className="size-full" label={c.label}>
              {(box) => <>{layer(c, `g-${c.id}`, box)}<Tag side={c.id === ORIGINAL_ID ? 'О' : '·'} text={c.label} className="left-1.5 top-1.5" /></>}
            </Pane>
          </div>
          <figcaption className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px]">
            <span className="num min-w-0 flex-1 text-mute">{infoOf(c)}</span>
            {onStar && c.starrable && <StarButton on={starred === c.id} onClick={() => onStar(c.id)} />}
          </figcaption>
        </figure>
      ))}
    </div>
  )
}

function Legend() {
  const rows: Array<[string, string]> = [
    ['1 – 9', 'вариант на стороне Б'], ['0', 'оригинал на стороне А'], ['пробел', 'мигнуть (держи)'], ['← →', 'соседний файл'],
    ['+ −', 'масштаб'], ['F', 'по размеру'], ['K', 'играть / пауза (видео)'], [', .', 'кадр назад / вперёд (видео)'], ['колесо, щипок', 'масштаб'], ['двойной клик', '100% или по размеру'],
  ]
  return (
    <dl className="grid gap-x-6 gap-y-1 rounded-md border border-line bg-panel p-3 text-[13px] sm:grid-cols-2" aria-label="Клавиши окна сравнения">
      {rows.map(([k, v]) => (
        <div key={k} className="flex gap-3"><dt className="num w-28 shrink-0 text-accent">{k}</dt><dd className="m-0 text-mute">{v}</dd></div>
      ))}
    </dl>
  )
}
