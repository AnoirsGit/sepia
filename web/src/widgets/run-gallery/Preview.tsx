import { Link } from 'react-router'
import type { Tile } from '@/entities/run/lib/rows'
import { TILE_WORD } from '@/entities/run/lib/rows'
import { formatDuration } from '@/shared/lib/format'
import { IconStar } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { SoundOrText } from './SoundOrText'

export type PreviewSize = 'feed' | 'page'

// Высота ряда зависит от числа картинок: когда вариантов мало, они крупные и занимают место, а не жмутся слева.
// Классы записаны целиком — иначе Tailwind их не увидит.
function heightClass(size: PreviewSize, count: number): string {
  if (size === 'page') return count <= 3 ? 'h-64 md:h-[480px]' : count <= 5 ? 'h-56 md:h-[360px]' : 'h-48 md:h-72'
  return count <= 3 ? 'h-56 md:h-[420px]' : count <= 5 ? 'h-48 md:h-72' : 'h-44 md:h-52'
}

const clampAspect = (a: number) => Math.max(0.5, Math.min(2.2, a))

/**
 * Одна картинка ряда: сразу видна, без открытия, в настоящих пропорциях (без обрезки: `contain` на спокойной подложке).
 * Неготовая — тихая заглушка с состоянием; сломанная ссылка — заглушка «файл не найден». Клик — просмотр на весь экран.
 */
export function Preview({ tile, aspect, size, count, onOpen, onStar }: { tile: Tile; aspect: number; size: PreviewSize; count: number; onOpen: () => void; onStar?: () => void }) {
  if (tile.kind === 'audio' || tile.kind === 'text') return <SoundOrText tile={tile} onStar={onStar} /> // шаг 9б: плеер или текст
  const ready = tile.state === 'ready' && tile.url
  const own = tile.media?.width && tile.media.height ? tile.media.width / tile.media.height : aspect
  const wrap = `relative ${heightClass(size, count)} overflow-hidden rounded-md border border-line bg-raise`
  const style = { aspectRatio: String(clampAspect(own)) }
  const dead = tile.state === 'failed' || tile.state === 'skipped' || tile.state === 'noresult' || tile.state === 'unknown'
  return (
    <figure className="group m-0 shrink-0">
      {ready ? (
        <div className={wrap} style={style}>
          <button type="button" onClick={onOpen} aria-label={`Открыть: ${tile.label}`} className="block size-full cursor-zoom-in">
            {tile.kind === 'video'
              ? <SafeVideo src={`${tile.url}#t=0.1`} path={tile.path} muted preload="metadata" className="size-full object-contain" />
              : <SafeImg src={tile.url!} alt={tile.label} path={tile.path} loading="lazy" className="size-full" />}
          </button>
          {tile.kind === 'video' && <span aria-hidden className="pointer-events-none absolute bottom-2 left-2 grid size-7 place-items-center rounded-full bg-black/60 text-[11px] text-white">▶</span>}
          {onStar && tile.seq !== null && (
            <button
              type="button" onClick={onStar} aria-pressed={tile.starred} aria-label={tile.starred ? 'Снять отметку «лучший»' : 'Отметить как лучший'} title="Лучший (F в просмотре)"
              className={`absolute right-1.5 top-1.5 grid size-8 cursor-pointer place-items-center rounded-full bg-black/55 hover:bg-black/75 focus-visible:opacity-100 ${tile.starred ? 'text-st-cancelling opacity-100' : 'text-white opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-90'}`}
            >
              <IconStar filled={tile.starred} size={17} />
            </button>
          )}
        </div>
      ) : dead ? (
        <Link to={`/runs/${tile.runId}#steps`} className={`${wrap} grid place-items-center gap-1 p-3 text-center text-ink/75 hover:bg-line`} style={style}>
          <span className={`text-[13px] ${tile.state === 'failed' ? 'text-st-fail' : ''}`}>{tile.state === 'failed' ? `упало${tile.error ? `: ${tile.error.slice(0, 80)}` : ''}` : TILE_WORD[tile.state]}</span>
          <span className="text-[11px] underline">как шёл прогон →</span>
        </Link>
      ) : (
        <div className={`${wrap} grid place-items-center border-dashed ${tile.state === 'running' ? 'animate-pulse' : ''}`} style={style} aria-label={`${tile.label}: ${TILE_WORD[tile.state]}`}>
          <span className="text-[13px] text-ink/75">{TILE_WORD[tile.state]}</span>
        </div>
      )}
      <figcaption className="mt-1 flex max-w-full items-baseline justify-between gap-2 text-[12px]">
        <span className={`truncate font-medium ${tile.cid === 'orig' ? 'text-mute' : ''}`} title={tile.label}>{tile.label}</span>
        {tile.gpuSeconds != null && <span className="shrink-0 text-mute">{formatDuration(tile.gpuSeconds)}</span>}
      </figcaption>
    </figure>
  )
}

/** Запасные пропорции ряда — для оригинала, о размере которого сервер не говорит: у него те же пропорции, что у результатов. */
export function rowAspect(tiles: Tile[]): number {
  const m = tiles.find((t) => t.media?.width && t.media.height)?.media
  return m?.width && m.height ? clampAspect(m.width / m.height) : 1
}
