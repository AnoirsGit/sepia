import type { Pipeline } from '@contract'
import { Panel } from '@/shared/ui/Panel'
import { selectPreset, setPresetVary, type Draft } from '../model/request'

/**
 * «Стиль» — готовые наборы значений пайплайна (`presets`). Выбранный набор кладёт свои значения в поля;
 * «Сравнить стили» вместо одного выбирает несколько, и каждая картинка проходит через каждый стиль.
 */
export function PresetPicker({ pipeline, draft, onChange }: { pipeline: Pipeline; draft: Draft; onChange: (d: Draft) => void }) {
  const presets = pipeline.presets ?? []
  const compare = draft.vary?.param === 'preset'
  // Включая сравнение, стартуем с текущего стиля и ещё одного: сравнивать одно с самим собой незачем.
  const first = draft.preset ?? presets[0]!.id
  const second = presets.find((x) => x.id !== first)?.id
  const picked = compare ? draft.vary!.values : draft.preset ? [draft.preset] : []
  const chip = (on: boolean) =>
    `min-h-9 cursor-pointer rounded-full border px-3 py-1 ${on ? 'border-accent bg-accent-soft font-medium text-accent' : 'border-line text-mute hover:bg-raise hover:text-ink'}`

  function toggle(id: string) {
    if (!compare) return onChange(selectPreset(pipeline, draft, draft.preset === id ? null : id))
    // порядок — как в описании пайплайна: от него зависит порядок шагов
    onChange(setPresetVary(draft, presets.map((p) => p.id).filter((x) => (x === id ? !picked.includes(id) : picked.includes(x)))))
  }

  return (
    <Panel className="p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-medium">Стиль</h3>
        <label className="flex cursor-pointer items-center gap-2 text-mute">
          <input
            type="checkbox" className="size-4 accent-[var(--accent)]" checked={compare}
            onChange={(e) => onChange(setPresetVary(draft, e.target.checked ? [first, ...(second ? [second] : [])] : null))}
          />
          Сравнить стили
        </label>
      </div>
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Стили">
        {presets.map((p) => (
          <button key={p.id} type="button" aria-pressed={picked.includes(p.id)} title={p.hint} onClick={() => toggle(p.id)} className={chip(picked.includes(p.id))}>
            {p.label}
          </button>
        ))}
        {compare && (
          <>
            <button type="button" onClick={() => onChange(setPresetVary(draft, presets.map((p) => p.id)))} className="min-h-9 cursor-pointer rounded-full border border-accent px-3 text-accent hover:bg-accent-soft">Все стили</button>
            <button type="button" onClick={() => onChange(setPresetVary(draft, []))} className="min-h-9 cursor-pointer rounded-full border border-line px-3 text-mute hover:bg-raise">Снять все</button>
          </>
        )}
      </div>
      <p className="mt-2 text-[12px] text-mute">
        {compare ? 'Каждая картинка пройдёт через каждый выбранный стиль. Подробности стиля — в нижних полях у каждого свои.'
          : draft.preset ? 'Значения стиля легли в поля ниже (метка «из стиля»). Поправишь такое поле — стиль снимется, значения останутся твоими.'
          : 'Стиль не выбран: поля ниже заполняешь сам.'}
      </p>
    </Panel>
  )
}
