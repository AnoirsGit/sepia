import { memo, useState } from 'react'
import type { Work } from '@/entities/run/lib/works'
import { formatDuration } from '@/shared/lib/format'
import { IconCheck, IconPlay, IconStar } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'

// Ряд ровный по высоте, ширина — по пропорциям файла. Крайние пропорции подрезаем: полоска в палец шириной или лента
// во весь экран не читаются. У звука и текста своих пропорций нет — им карточка чуть шире квадрата.
const SHAPE = 1.35
const shapeOf = (w: Work) => (w.kind === 'audio' || w.kind === 'text' ? SHAPE : w.width && w.height ? Math.max(0.6, Math.min(2.4, w.width / w.height)) : 1)
/** Место плитки в ряду: доля ширины и сколько просит. `--tile` — высота ряда, её ставит сетка. */
export const place = (shape: number) => ({ flexGrow: Math.round(shape * 100), flexBasis: `calc(var(--tile) * ${shape})` })

const ROUND = 'absolute top-1.5 grid size-8 cursor-pointer place-items-center rounded-full transition-opacity focus-visible:opacity-100'
const HIDDEN = 'opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-75'
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** Картинка или первый кадр. Под мышью ролик идёт без звука; сам по себе — никогда. */
function Still({ work: w, playing }: { work: Work; playing: boolean }) {
  // Пропорций не знаем — показываем файл целиком: обрезать наугад хуже, чем оставить поля.
  const fit = w.width && w.height ? 'cover' as const : 'contain' as const
  return (
    <>
      {w.thumb ? <SafeImg src={w.thumb} alt="" path={w.path} loading="lazy" fit={fit} className="size-full" />
        : <SafeVideo src={`${w.url}#t=0.1`} path={w.path} muted playsInline preload="metadata" className="size-full object-cover" />}
      {playing && <video src={w.url} autoPlay muted loop playsInline className="absolute inset-0 size-full object-cover" />}
    </>
  )
}

/** Звук и текст: слушают и читают прямо здесь, просмотр на весь экран им не нужен. */
function Words({ work: w }: { work: Work }) {
  return (
    <div className="flex size-full flex-col gap-1.5 p-3">
      {/* Отступ — под галочку и звезду; галочка здесь видна всегда: закрывать ей нечего. */}
      <p className="num shrink-0 px-6 text-[12px] leading-5 text-mute">{w.kind === 'text' ? 'Текст' : `Звук${w.seconds != null ? ` · ${formatDuration(w.seconds)}` : ''}`}</p>
      <p className={`min-h-0 text-[13px] leading-snug ${w.kind === 'text' ? 'line-clamp-2 text-mute' : 'line-clamp-3 flex-1 !text-[14px]'}`} title={w.title}>{w.title}</p>
      {w.kind === 'audio'
        ? <audio controls preload="none" src={w.url} aria-label={w.title} className="h-8 w-full shrink-0" />
        : <a href={w.url} target="_blank" rel="noreferrer" className="min-h-0 flex-1 overflow-hidden whitespace-pre-wrap text-[13px] leading-snug hover:underline" title="Открыть весь текст">{w.text || 'Открыть текст'}</a>}
    </div>
  )
}

interface Props {
  work: Work
  task: string // подпись задачи; пусто — она и так названа фильтром
  chosen: boolean
  choosing: boolean // что-то уже выбрано: галочки видны у всех
  onOpen: (w: Work) => void
  onChoose: (w: Work) => void
  onStar: (w: Work) => void
}

/** Плитка работы: картинка — в просмотр, галочка — выбрать, звезда — отметить. Подпись видна всегда. */
export const WorkTile = memo(function WorkTile({ work: w, task, chosen, choosing, onOpen, onChoose, onStar }: Props) {
  const [playing, setPlaying] = useState(false)
  const shape = shapeOf(w)
  const visual = w.kind === 'image' || w.kind === 'video'
  return (
    <li className="min-w-0 max-w-full" style={place(shape)}>
      <div className="group relative" style={{ aspectRatio: shape }}
        onPointerEnter={(e) => { if (w.kind === 'video' && e.pointerType === 'mouse' && !still()) setPlaying(true) }} onPointerLeave={() => setPlaying(false)}>
        {visual ? (
          <button type="button" onClick={() => onOpen(w)} aria-label={`Открыть: ${w.title}${w.how ? `, ${w.how}` : ''}`} className={`tile size-full cursor-zoom-in focus-visible:outline-accent ${chosen ? 'outline-accent' : ''}`}>
            <Still work={w} playing={playing} />
          </button>
        ) : <div className={`tile size-full !cursor-default ${chosen ? 'outline-accent' : ''}`}><Words work={w} /></div>}
        {w.kind === 'video' && (
          <span className="pointer-events-none absolute bottom-1.5 left-1.5 flex h-6 items-center gap-1 rounded-full bg-black/60 px-2 text-[11px] text-white">
            <IconPlay size={11} />{w.seconds != null && <span className="num">{formatDuration(w.seconds)}</span>}
          </span>
        )}
        <button type="button" role="checkbox" aria-checked={chosen} aria-label={`Выбрать: ${w.title}`} onClick={() => onChoose(w)} className={`${ROUND} left-1 ${chosen || choosing || !visual ? '' : HIDDEN}`}>
          <span className={`grid size-5 place-items-center rounded-md border ${chosen ? 'border-accent bg-accent text-accent-ink' : visual ? 'border-white/80 bg-black/45 text-white hover:bg-black/70' : 'border-mute hover:bg-press'}`}>{chosen && <IconCheck size={14} />}</span>
        </button>
        {w.starred !== null && (
          <button type="button" aria-pressed={w.starred} aria-label={w.starred ? 'Снять отметку «лучший»' : 'Отметить как лучший'} title={w.starred ? 'Снять отметку' : 'Отметить как лучший'} onClick={() => onStar(w)}
            className={`${ROUND} right-1.5 bg-black/55 hover:bg-black/75 ${w.starred ? 'text-[#e6b84d]' : `text-white ${HIDDEN}`}`}>
            <IconStar filled={w.starred} size={16} />
          </button>
        )}
      </div>
      <div className="px-0.5 pb-2.5 pt-1.5 text-[12px] leading-4">
        <p className="truncate" title={[w.how, task].filter(Boolean).join(' · ')}>{w.how || task || ' '}{w.how && task && <span className="text-mute"> · {task}</span>}</p>
        <p className="truncate text-mute" title={w.path || w.title}>{visual ? w.title : w.path.split('/').at(-1)}</p>
      </div>
    </li>
  )
})
