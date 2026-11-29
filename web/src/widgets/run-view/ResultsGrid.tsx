import type { Step } from '@contract'
import { formatDuration } from '@/shared/lib/format'

export function ResultsGrid({ steps }: { steps: Step[] }) {
  const done = steps.filter((s) => s.result)
  if (!done.length) return <p className="text-mute">Результатов пока нет.</p>
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(110px,1fr))] gap-2">
      {done.map((s) => (
        <li key={s.seq} className="overflow-hidden rounded border border-line bg-panel">
          <a href={s.result!.url} target="_blank" rel="noreferrer" className="block">
            <img src={s.result!.url} alt={`Результат шага ${s.seq}`} className="aspect-[4/5] w-full object-cover" />
          </a>
          <div className="num flex justify-between px-2 py-1 text-[11px] text-mute">
            <span>шаг {s.seq}</span><span>{formatDuration(s.result!.gpuSeconds)}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}
