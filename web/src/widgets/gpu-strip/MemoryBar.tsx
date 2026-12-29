import type { CardMemory } from '@/entities/executor/lib/strip'
import { formatGb } from '@/shared/lib/format'

/** Память карты полосой. Цвет спокойный: занятая память — не тревога и не ход задания. */
export function MemoryBar({ memory }: { memory: CardMemory }) {
  const text = `${formatGb(memory.usedMb)} из ${formatGb(memory.totalMb)} ГБ`
  return (
    <div className="text-[13px]">
      <div className="mb-1.5 flex justify-between gap-4"><span className="text-mute">Память занята</span><span className="num">{text}</span></div>
      <div role="meter" aria-label="Память карты" aria-valuemin={0} aria-valuemax={100} aria-valuenow={memory.percent} aria-valuetext={text} className="h-1.5 overflow-hidden rounded-full bg-raise">
        <div className="h-full rounded-full bg-mute transition-[width] duration-700" style={{ width: `${memory.percent}%` }} />
      </div>
    </div>
  )
}
