import type { Pipeline } from '@contract'

const base = 'min-h-9 cursor-pointer px-3 py-1 text-[14px] first:rounded-l-md last:rounded-r-md border-y border-r first:border-l'

/**
 * «Воркфлоу»: переключатель вариантов группы (простой · с лицами · только лица). Выбранный подсвечен;
 * что переносится при переключении — решает вызывающий (`carryVariant`).
 */
export function VariantSwitch({ variants, current, onPick, extra }: { variants: Pipeline[]; current: Pipeline; onPick: (to: Pipeline) => void; extra?: React.ReactNode }) {
  if (variants.length < 2) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2" role="group" aria-label="Воркфлоу">
      <span className="text-[13px] text-mute">Воркфлоу</span>
      <div className="inline-flex">
        {variants.map((v) => (
          <button key={v.id} type="button" aria-pressed={v.id === current.id} title={v.description} onClick={() => v.id !== current.id && onPick(v)}
            className={`${base} ${v.id === current.id ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>
            {v.variant ?? v.title}
          </button>
        ))}
      </div>
      {extra}
    </div>
  )
}
