import type { Tile } from '@/entities/run/lib/rows'
import { TILE_WORD } from '@/entities/run/lib/rows'
import { formatDuration } from '@/shared/lib/format'

export type PreviewSize = 'feed' | 'page'
const HEIGHT: Record<PreviewSize, string> = { feed: 'h-44 md:h-52', page: 'h-56 md:h-72' }

/**
 * Одна картинка ряда: сразу видна, без открытия. Неготовая — тихая заглушка с состоянием. Клик — просмотр на весь экран.
 * Ширина следует пропорциям кадра (`aspect`), высота общая у всего ряда.
 */
export function Preview({ tile, aspect, size, onOpen }: { tile: Tile; aspect: number; size: PreviewSize; onOpen: () => void }) {
  const ready = tile.state === 'ready' && tile.url
  const wrap = `relative ${HEIGHT[size]} overflow-hidden rounded-md border border-line bg-raise`
  const style = { aspectRatio: String(aspect) }
  return (
    <figure className="m-0 shrink-0">
      {ready ? (
        <button type="button" onClick={onOpen} aria-label={`Открыть: ${tile.label}`} className={`${wrap} block cursor-zoom-in focus-visible:outline-2`} style={style}>
          {tile.kind === 'video'
            ? <video src={`${tile.url}#t=0.1`} muted preload="metadata" className="size-full object-cover" />
            : <img src={tile.url!} alt={tile.label} loading="lazy" draggable={false} className="size-full object-cover" />}
          {tile.kind === 'video' && <span aria-hidden className="absolute bottom-2 left-2 grid size-7 place-items-center rounded-full bg-black/60 text-[11px] text-white">▶</span>}
        </button>
      ) : (
        <div className={`${wrap} grid place-items-center ${tile.state === 'running' ? 'animate-pulse' : ''}`} style={style} aria-label={`${tile.label}: ${TILE_WORD[tile.state]}`}>
          <span className={`text-[12px] ${tile.state === 'failed' ? 'text-st-fail' : tile.state === 'unknown' ? 'text-st-unknown' : 'text-mute'}`}>{TILE_WORD[tile.state]}</span>
        </div>
      )}
      <figcaption className="mt-1 flex max-w-full items-baseline justify-between gap-2 text-[12px]" style={{ maxWidth: '100%' }}>
        <span className={`truncate font-medium ${tile.cid === 'orig' ? 'text-mute' : ''}`}>{tile.label}</span>
        {tile.gpuSeconds != null && <span className="num shrink-0 text-mute">{formatDuration(tile.gpuSeconds)}</span>}
      </figcaption>
    </figure>
  )
}

/** Пропорции ряда: берём первый кадр с известным размером, иначе квадрат. Оригинал и варианты показываются в одной рамке. */
export function rowAspect(tiles: Tile[]): number {
  const m = tiles.find((t) => t.media?.width && t.media.height)?.media
  return m?.width && m.height ? Math.max(0.5, Math.min(2.2, m.width / m.height)) : 1
}
