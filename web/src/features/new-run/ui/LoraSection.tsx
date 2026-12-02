import { useState, type Dispatch, type SetStateAction } from 'react'
import type { LoraFile, Pipeline } from '@contract'
import { ruNumber } from '@/shared/lib/labels'
import { usePipelines } from '@/entities/pipeline/model/store'
import { appendTrigger, addLora, carryDraft, clampStrength, loraBase, loraLabel, MAX_LORAS, removeLora, setStrength, STRENGTH_MAX, STRENGTH_MIN } from '../model/loras'
import { editValue, type Draft } from '../model/request'
import { ALL, useLoras } from '../model/useLoras'
import { LoraPicker } from './LoraPicker'

/**
 * Блок «LoRA» для пайплайнов, которые их принимают (`pipeline.lora`): выбранные — строками с силой и словами-триггерами
 * (нажал — слово дописалось в подсказку), «+ LoRA» открывает выбор.
 */
export function LoraSection({ pipeline, draft, setDraft, onSwitch }: { pipeline: Pipeline; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; onSwitch?: (pipelineId: string, draft: Draft) => void }) {
  const family = pipeline.lora?.family
  const { list } = useLoras(family ? ALL : undefined) // выбранные могли сменить семейство — ищем среди всех
  const pipelines = usePipelines((s) => s.pipelines)
  const [open, setOpen] = useState(false)
  if (!pipeline.lora) return null
  const byName = new Map((list ?? []).map((l) => [l.name, l]))
  const promptParam = pipeline.params.find((p) => p.name === 'prompt' && p.type === 'text')
  const set = (f: (l: Draft['loras']) => Draft['loras']) => setDraft((d) => ({ ...d, loras: f(d.loras) }))
  const trigger = (word: string) => {
    if (!promptParam) return
    setDraft((d) => editValue(pipeline, d, promptParam.name, appendTrigger(String(d.values[promptParam.name] ?? ''), word)))
  }

  return (
    <section aria-label="LoRA" className="rounded-md border border-line bg-panel p-3">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="font-medium">LoRA</h3>
        <button type="button" disabled={draft.loras.length >= MAX_LORAS} onClick={() => setOpen(true)} className="min-h-9 cursor-pointer rounded-md border border-line px-3 hover:bg-raise disabled:cursor-not-allowed disabled:opacity-50">+ LoRA</button>
      </div>
      {draft.loras.length === 0 ? (
        <p className="text-[12px] text-mute">Свои LoRA не выбраны. Они добавляются к стилю или ко всему запуску после основной цепочки.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {draft.loras.map((l) => {
            const file: LoraFile | undefined = byName.get(l.name)
            return (
              <li key={l.name} className="rounded border border-line p-2">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="truncate font-medium">{file ? loraLabel(file) : loraBase(l.name)}</div>
                    <div className="truncate font-mono text-[11px] text-mute" title={l.name}>{l.name}</div>
                  </div>
                  <button type="button" aria-label={`Убрать ${loraBase(l.name)}`} onClick={() => set((x) => removeLora(x, l.name))} className="min-h-9 cursor-pointer rounded px-2 text-mute hover:bg-raise hover:text-st-fail">убрать</button>
                </div>
                {file && file.triggers.length > 0 && promptParam && (
                  <div className="mt-1 flex flex-wrap items-center gap-1" role="group" aria-label="Слова-триггеры">
                    <span className="text-[12px] text-mute">в подсказку:</span>
                    {file.triggers.map((t) => <button key={t} type="button" onClick={() => trigger(t)} className="min-h-7 cursor-pointer rounded-full border border-line px-2 text-[12px] hover:bg-raise">{t}</button>)}
                  </div>
                )}
                <div className="mt-2 flex items-center gap-3">
                  <input type="range" min={STRENGTH_MIN} max={STRENGTH_MAX} step={0.05} value={l.strength} aria-label={`Сила: ${loraBase(l.name)}`}
                    onChange={(e) => set((x) => setStrength(x, l.name, e.target.valueAsNumber))} className="flex-1 accent-[var(--accent)]" />
                  <input type="number" min={STRENGTH_MIN} max={STRENGTH_MAX} step={0.05} value={l.strength} aria-label={`Сила числом: ${loraBase(l.name)}`}
                    onChange={(e) => set((x) => setStrength(x, l.name, e.target.valueAsNumber))} onBlur={(e) => set((x) => setStrength(x, l.name, clampStrength(e.target.valueAsNumber)))}
                    className="min-h-9 w-20 rounded border border-line bg-bg px-2 text-right" />
                  <span className="hidden w-10 text-right text-[12px] text-mute sm:inline">{ruNumber(l.strength)}</span>
                </div>
              </li>
            )
          })}
        </ul>
      )}
      {open && (
        <LoraPicker
          pipeline={pipeline} pipelines={pipelines} chosen={draft.loras.map((l) => l.name)}
          onPick={(f) => set((x) => addLora(x, f.name))}
          onSwitch={onSwitch && ((to, f) => onSwitch(to.id, carryDraft(pipeline, to, draft, f.name, (n) => byName.get(n)?.family)))}
          onClose={() => setOpen(false)}
        />
      )}
    </section>
  )
}
