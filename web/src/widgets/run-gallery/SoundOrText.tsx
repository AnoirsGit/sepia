import { Link } from 'react-router'
import type { Tile } from '@/entities/run/lib/rows'
import { TILE_WORD } from '@/entities/run/lib/rows'
import { formatDuration } from '@/shared/lib/format'
import { IconStar } from '@/shared/ui/icons'

/** Длина звука: короткая фраза — с десятыми («1,4 с»), длинная — как время карты («2 мин 5 с»). */
const soundLength = (s: number) => (s < 60 ? `${s.toLocaleString('ru-RU', { maximumFractionDigits: 1 })} с` : formatDuration(s))

/**
 * Звук и текст (шаг 9б): не картинка в рамке, а карточка — строка, под ней плеер или начало текста. Просмотр на весь
 * экран им не нужен: слушают и читают прямо в ленте. Неготовая — та же карточка со словом состояния на месте плеера.
 * `compact` — для ячейки таблицы «файл × вариант»: подпись там уже стоит в заголовке столбца.
 */
export function SoundOrText({ tile, onStar, compact }: { tile: Tile; onStar?: () => void; compact?: boolean }) {
  const ready = tile.state === 'ready' && tile.url
  const dead = tile.state === 'failed' || tile.state === 'skipped' || tile.state === 'noresult' || tile.state === 'unknown'
  const word = tile.state === 'failed' ? `упало${tile.error ? `: ${tile.error.slice(0, 80)}` : ''}` : TILE_WORD[tile.state]
  const seconds = tile.media?.seconds
  return (
    <figure className={`group m-0 shrink-0 ${compact ? 'w-full' : 'w-72 md:w-80'}`} aria-label={`${tile.kind === 'audio' ? 'Звук' : 'Текст'}: ${tile.label}`}>
      <div className={`relative flex flex-col gap-2 rounded-md border border-line bg-raise p-3 ${ready ? '' : 'border-dashed'} ${tile.state === 'running' ? 'animate-pulse' : ''}`}>
        {!compact && <p className={`line-clamp-3 text-[13px] ${onStar ? 'pr-8' : ''}`} title={tile.label}>{tile.label}</p>}
        {ready && tile.kind === 'audio' && <audio controls preload="metadata" src={tile.url!} className="h-9 w-full" />}
        {ready && tile.kind === 'text' && (
          <>
            <p className="max-h-48 overflow-auto whitespace-pre-wrap rounded bg-panel px-2 py-1.5 text-[13px] leading-snug">{tile.media?.text ?? ''}</p>
            <a href={tile.url!} target="_blank" rel="noreferrer" className="self-start text-[12px] text-mute underline hover:text-ink">весь текст →</a>
          </>
        )}
        {!ready && (dead
          ? <Link to={`/runs/${tile.runId}#steps`} className={`text-[13px] hover:underline ${tile.state === 'failed' ? 'text-st-fail' : 'text-ink/75'}`}>{word} · как шёл прогон →</Link>
          : <span className="text-[13px] text-ink/75">{word}</span>)}
        {onStar && tile.seq !== null && ready && (
          <button
            type="button" onClick={onStar} aria-pressed={tile.starred} aria-label={tile.starred ? 'Снять отметку «лучший»' : 'Отметить как лучший'} title="Лучший"
            className={`absolute right-1.5 top-1.5 grid size-8 cursor-pointer place-items-center rounded-full hover:bg-line focus-visible:opacity-100 ${tile.starred ? 'text-st-cancelling opacity-100' : 'text-mute opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-90'}`}
          >
            <IconStar filled={tile.starred} size={16} />
          </button>
        )}
      </div>
      {(seconds != null || tile.gpuSeconds != null) && (
        <figcaption className="mt-1 flex justify-between gap-2 text-[12px] text-mute">
          <span>{seconds != null ? `звук ${soundLength(seconds)}` : ''}</span>
          {tile.gpuSeconds != null && <span>карта {formatDuration(tile.gpuSeconds)}</span>}
        </figcaption>
      )}
    </figure>
  )
}
