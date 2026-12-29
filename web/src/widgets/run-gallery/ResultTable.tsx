import { useState } from 'react'
import { Link } from 'react-router'
import type { Tile } from '@/entities/run/lib/rows'
import { TILE_WORD } from '@/entities/run/lib/rows'
import type { TableLayout } from '@/entities/run/lib/table'
import { fraction } from '@/features/lightbox/lib/nav'
import { formatDuration } from '@/shared/lib/format'
import { IconStar } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { rowAspect } from './Preview'
import { SoundOrText } from './SoundOrText'

const clamp = (a: number) => Math.max(0.5, Math.min(2.2, a))

/**
 * Ячейка таблицы: результат прямо в ячейке, звезда в углу, под мышью — шторка до/после поверх оригинала
 * (пальцу и перу шторка не нужна: у них клик). Клик открывает просмотр на этой ячейке. Неготовая — тихая заглушка.
 */
function Cell({ tile, orig, aspect, onOpen, onStar }: { tile: Tile; orig: Tile | null; aspect: number; onOpen: () => void; onStar?: () => void }) {
  const [frac, setFrac] = useState<number | null>(null)
  if (tile.kind === 'audio' || tile.kind === 'text') return <SoundOrText tile={tile} onStar={onStar} compact /> // шаг 9б
  const ready = tile.state === 'ready' && tile.url
  const style = { aspectRatio: String(clamp(tile.media?.width && tile.media.height ? tile.media.width / tile.media.height : aspect)) }
  const box = 'relative w-full overflow-hidden rounded-md border border-line bg-raise'
  if (!ready) {
    const dead = tile.state === 'failed' || tile.state === 'noresult' || tile.state === 'unknown'
    const word = tile.state === 'failed' ? `упало${tile.error ? `: ${tile.error.slice(0, 60)}` : ''}` : TILE_WORD[tile.state]
    return dead
      ? <Link to={`/runs/${tile.runId}#steps`} style={style} className={`${box} grid place-items-center p-2 text-center text-[12px] hover:bg-line ${tile.state === 'failed' ? 'text-st-fail' : 'text-ink/75'}`}>{word}</Link>
      : <div style={style} className={`${box} grid place-items-center border-dashed text-[12px] text-ink/75 ${tile.state === 'running' ? 'animate-pulse' : ''}`} aria-label={`${tile.label}: ${word}`}>{word}</div>
  }
  const slider = tile.kind === 'image' && orig?.url && orig.state === 'ready'
  return (
    <div
      className={`group ${box}`} style={style}
      onPointerMove={slider ? (e) => { if (e.pointerType === 'mouse') setFrac(fraction(e.clientX, e.currentTarget.getBoundingClientRect().left, e.currentTarget.getBoundingClientRect().width)) } : undefined}
      onPointerLeave={() => setFrac(null)}
    >
      <button type="button" onClick={onOpen} aria-label={`Открыть: ${tile.label}`} className="block size-full cursor-zoom-in">
        {tile.kind === 'video'
          ? <SafeVideo src={`${tile.url}#t=0.1`} path={tile.path} muted preload="metadata" className="size-full object-contain" />
          : <SafeImg src={tile.url!} alt={tile.label} path={tile.path} loading="lazy" className="size-full" />}
      </button>
      {slider && frac !== null && (
        <>
          {/* Слева от шторки — оригинал («до»), справа — результат. Слой не ловит мышь: клик идёт в кнопку под ним. */}
          <div aria-hidden className="pointer-events-none absolute inset-0 bg-raise" style={{ clipPath: `inset(0 ${(1 - frac) * 100}% 0 0)` }}>
            <SafeImg src={orig!.url!} alt="" path={null} className="size-full" />
          </div>
          <div aria-hidden className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/90 shadow" style={{ left: `${frac * 100}%` }} />
          <span aria-hidden className="pointer-events-none absolute bottom-1 left-1 rounded bg-black/60 px-1.5 text-[11px] text-white">до</span>
          <span aria-hidden className="pointer-events-none absolute bottom-1 right-1 rounded bg-black/60 px-1.5 text-[11px] text-white">после</span>
        </>
      )}
      {tile.kind === 'video' && <span aria-hidden className="pointer-events-none absolute bottom-1.5 left-1.5 grid size-6 place-items-center rounded-full bg-black/60 text-[10px] text-white">▶</span>}
      {onStar && tile.seq !== null && (
        <button
          type="button" onClick={onStar} aria-pressed={tile.starred} aria-label={tile.starred ? 'Снять отметку «лучший»' : 'Отметить как лучший'} title="Лучший (F в просмотре)"
          className={`absolute right-1 top-1 grid size-8 cursor-pointer place-items-center rounded-full bg-black/55 hover:bg-black/75 focus-visible:opacity-100 ${tile.starred ? 'text-st-cancelling opacity-100' : 'text-white opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-90'}`}
        >
          <IconStar filled={tile.starred} size={16} />
        </button>
      )}
    </div>
  )
}

/**
 * Таблица «файл × вариант» для блока прогона. Прокручивается по горизонтали внутри своей рамки, страница не ползёт;
 * первый столбец (оригинал с названием файла) приклеен слева, чтобы на телефоне было видно, чей это ряд.
 */
export function ResultTable({ layout, limit, onOpen, onStar }: { layout: TableLayout; limit: number; onOpen: (file: string, tile: string) => void; onStar: (t: Tile) => void }) {
  const n = layout.cols.length + 1
  const head = 'px-1 pb-1 text-left text-[12px] font-normal text-mute'
  return (
    <div className="max-w-full overflow-x-auto" role="region" aria-label="Результаты: файлы по строкам, варианты по столбцам" tabIndex={0}>
      {/* Столбцы делят ширину поровну: пять моделей видны без прокрутки, а две не раздуваются на весь экран. Уже 9rem не жмём — дальше прокрутка. */}
      <table className="-mx-2 table-fixed border-separate border-spacing-x-2 border-spacing-y-1.5" style={{ width: 'calc(100% + 1rem)', minWidth: `${n * 9.5}rem`, maxWidth: `${n * 17}rem` }}>
        <thead>
          <tr>
            <th scope="col" className={`${head} sticky left-0 z-10 bg-[var(--under)]`}>оригинал</th>
            {layout.cols.map((c) => <th key={c.cid} scope="col" className={head}><span className="block truncate" title={c.label}>{c.label}</span></th>)}
          </tr>
        </thead>
        <tbody>
          {layout.rows.slice(0, limit).map((r) => {
            const aspect = rowAspect([r.orig, ...r.cells.filter((x): x is Tile => !!x)])
            return (
              <tr key={r.name}>
                <th scope="row" className="sticky left-0 z-10 bg-[var(--under)] p-0 pr-0 text-left align-top font-normal">
                  <Cell tile={r.orig} orig={null} aspect={aspect} onOpen={() => onOpen(r.name, r.orig.id)} />
                  <div className="mt-1 truncate text-[12px] text-mute" title={r.title}>{r.title}</div>
                </th>
                {r.cells.map((t, i) => (
                  <td key={layout.cols[i]!.cid} className="p-0 align-top">
                    {t ? (
                      <>
                        <Cell tile={t} orig={r.orig} aspect={aspect} onOpen={() => onOpen(r.name, t.id)} onStar={t.seq !== null ? () => onStar(t) : undefined} />
                        {t.gpuSeconds != null && <div className="mt-1 text-right text-[11px] text-mute">{formatDuration(t.gpuSeconds)}</div>}
                      </>
                    ) : <div className="rounded-md border border-dashed border-line text-center text-[12px] text-mute" style={{ aspectRatio: String(aspect) }} />}
                  </td>
                ))}
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
