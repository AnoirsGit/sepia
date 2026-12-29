import { useEffect, useMemo, useRef, useState } from 'react'
import { byDay, type Work } from '@/entities/run/lib/works'
import { place, WorkTile } from './WorkTile'

/** Высота ряда, точек экрана. Крупнее незачем: превью на сервере — до 320 точек по длинной стороне. */
export const SIZES = [120, 160, 200, 280]
// На телефоне тот же выбор — на треть мельче: иначе в ряд встаёт одна картинка. Пустой хвост в конце последнего ряда
// забирает лишнюю ширину себе: без него одинокая плитка растянулась бы во весь экран.
const ROWS = 'flex flex-wrap gap-x-1.5 after:grow-[1000000] after:content-[""] [--tile:calc(var(--size)*0.66)] md:[--tile:var(--size)]'
const size = (px: number) => ({ '--size': `${px}px` }) as React.CSSProperties
const PAGE = 240 // плиток за раз: в сотне прогонов их бывают тысячи

export function WorksGrid({ works, height, taskLabel, chosen, onOpen, onChoose, onStar }: {
  works: Work[]; height: number; taskLabel: (w: Work) => string; chosen: ReadonlySet<string>
  onOpen: (w: Work) => void; onChoose: (w: Work) => void; onStar: (w: Work) => void
}) {
  const [limit, setLimit] = useState(PAGE)
  const tail = useRef<HTMLDivElement>(null)
  // Следующую порцию берём заранее, за полтора экрана до конца: докрутить до пустоты нельзя.
  useEffect(() => {
    if (!tail.current) return
    const io = new IntersectionObserver((e) => { if (e.some((x) => x.isIntersecting)) setLimit((n) => n + PAGE) }, { rootMargin: '1500px' })
    io.observe(tail.current)
    return () => io.disconnect()
  }, [limit, works.length])
  const days = useMemo(() => byDay(works.slice(0, limit), Date.now()), [works, limit])
  return (
    <div className="flex flex-col gap-6" style={size(height)}>
      {days.map((d) => (
        <section key={d.key}>
          <h2 className="mb-2 text-[13px] text-mute">{d.title}</h2>
          <ul className={ROWS}>
            {d.items.map((w) => <WorkTile key={w.id} work={w} task={taskLabel(w)} chosen={chosen.has(w.id)} choosing={chosen.size > 0} onOpen={onOpen} onChoose={onChoose} onStar={onStar} />)}
          </ul>
        </section>
      ))}
      {works.length > limit && <div ref={tail} aria-hidden className="h-px" />}
    </div>
  )
}

/** Пока читаем: серые плитки на тех же местах, где встанут работы. */
export function WorksSkeleton({ height }: { height: number }) {
  return (
    <div aria-busy="true" aria-label="Читаю работы" style={size(height)}>
      <ul className={ROWS}>
        {[1, 0.8, 1.5, 1, 0.66, 1.78, 1, 0.8, 1.5, 0.8, 1, 1.33].map((s, i) => (
          <li key={i} className="pb-12" style={place(s)}><div className="animate-pulse rounded-xl bg-raise" style={{ aspectRatio: s }} /></li>
        ))}
      </ul>
    </div>
  )
}
