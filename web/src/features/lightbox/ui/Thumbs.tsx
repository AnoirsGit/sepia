import { useEffect, useRef } from 'react'
import { IconStar } from '@/shared/ui/icons'
import { lbKey, type LbCandidate } from '../model/store'

/** Варианты одного файла: миниатюра и подпись. В панели — сеткой; на телефоне — лентой под картинкой, она лежит на чёрном в обеих темах. */
export function Thumbs({ list, at, onPick, strip = false }: { list: LbCandidate[]; at: number; onPick: (i: number) => void; strip?: boolean }) {
  const cur = useRef<HTMLButtonElement>(null)
  // Листают и стрелками: открытый вариант не должен оказаться за краем списка.
  useEffect(() => { cur.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [at])
  return (
    <ul aria-label="Варианты файла" className={strip ? 'flex gap-2 overflow-x-auto pb-1' : 'grid max-h-52 grid-cols-5 gap-2 overflow-y-auto'}>
      {list.map((c, i) => (
        <li key={lbKey(c)} className={strip ? 'w-16 shrink-0' : 'min-w-0'}>
          <button ref={i === at ? cur : undefined} type="button" onClick={() => onPick(i)} aria-current={i === at} title={c.label} className="group block w-full cursor-pointer text-left">
            <span className={`relative block aspect-square overflow-hidden rounded-[var(--r)] border-2 ${strip ? 'bg-white/10' : 'bg-raise'} ${i !== at ? 'border-transparent opacity-75 group-hover:opacity-100' : strip ? 'border-white' : 'border-[var(--accent)]'}`}>
              {c.kind === 'video' && !c.thumb ? <video src={`${c.url}#t=0.1`} muted playsInline preload="metadata" className="size-full object-cover" /> : <img src={c.thumb ?? c.url} alt="" loading="lazy" draggable={false} className="size-full object-cover" />}
              {c.star?.starred && <span className="absolute right-1 top-1 rounded-full bg-black/60 p-0.5 text-[#e6b84d]"><IconStar filled size={11} /></span>}
            </span>
            <span className={`mt-1 block truncate text-[11px] leading-4 ${strip ? 'text-white/75' : i === at ? 'text-ink' : 'text-mute'}`}>{c.label}</span>
          </button>
        </li>
      ))}
    </ul>
  )
}
