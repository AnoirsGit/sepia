import { useState } from 'react'
import type { PipelineParam } from '@contract'
import { errorText } from '@/shared/api'
import { familyName, sourceText } from '../model/loras'
import { modelChoices, modelFits, modelLabel, noFamily } from '../model/models'
import { useFamilies } from '../model/useLoras'
import { useModelStore, useModels } from '../model/useModels'
import { CompareSelectField, SelectField } from './ParamFields'

/**
 * Параметр-файл модели (`type: 'model'`): список — файлы на диске нужного вида, с размером и семейством; у выбранного
 * можно сменить семейство (как у LoRA). Главный параметр с `compare` умеет «сравнить все модели».
 * Файл без семейства подходит любому пайплайну, но об этом сказано под списком.
 */
export function ModelField({ param, value, onChange, vary, onVary }: {
  param: PipelineParam; value: string; onChange: (v: string) => void
  vary?: string[] | null; onVary?: (v: string[] | null) => void
}) {
  const files = useModels(param.kind)
  const families = useFamilies()
  const [err, setErr] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const label = (id: string) => familyName(families, id)
  const byName = new Map((files ?? []).map((f) => [f.name, f]))
  const chosen = byName.get(value)
  const { options, blocked } = modelChoices(param, files ?? [], value, showAll)
  const hiddenCount = param.family ? modelChoices(param, files ?? [], value, true).options.length - modelChoices(param, files ?? [], value, false).options.length : 0
  const enriched: PipelineParam = { ...param, options }
  const optionLabel = (o: string) => { const f = byName.get(o); return f ? modelLabel(f, label) : `${o} · файла нет на диске` }

  async function change(f: string) {
    if (!chosen || !param.kind) return
    setErr(null)
    try { await useModelStore.getState().setFamily(param.kind, chosen.name, f === '' ? null : f) } catch (e) { setErr(errorText(e)) }
  }

  // Про выбранный файл: чьё семейство, откуда известно, подойдёт ли. Стоит под самим списком, внутри его строки.
  const about = (
    <>
      {(hiddenCount > 0 || showAll) && (
        <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-[12px] text-mute">
          <input type="checkbox" checked={showAll} onChange={(e) => setShowAll(e.target.checked)} className="size-4" />
          показать все файлы{hiddenCount > 0 && !showAll ? ` (ещё ${hiddenCount} — другого семейства или формата)` : ''}
        </label>
      )}
      {chosen && !noFamily(param.kind) && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-[12px] text-mute">
          <span>{chosen.family ? `${label(chosen.family)} · ${chosen.familySource === 'manual' ? sourceText('manual') : sourceText('folder')}` : 'семейство не указано — подойдёт любому, но лучше выбрать'}</span>
          <label className="ml-auto flex items-center gap-1">
            семейство
            <select value={chosen.familySource === 'manual' ? chosen.family ?? '' : ''} onChange={(e) => void change(e.target.value)} aria-label={`Семейство: ${chosen.name}`} className="field !w-auto !text-[12px]">
              <option value="">{chosen.familySource === 'manual' ? 'как в папке' : chosen.family ? `${label(chosen.family)} (по папке)` : 'не указано'}</option>
              {families.map((f) => <option key={f.id} value={f.id}>{f.label}</option>)}
            </select>
          </label>
        </div>
      )}
      {chosen && !modelFits(param, chosen) && <p role="alert" className="mt-1 text-[12px] text-st-fail">{modelFits({ ...param, kind: undefined }, chosen) ? `Загрузчик этого пайплайна не откроет «${chosen.name}»: нужен другой формат файла.` : `Это файл семейства «${label(chosen.family!)}», а пайплайну нужно «${label(param.family!)}».`}</p>}
      {err && <p role="alert" className="mt-1 text-[12px] text-st-fail">{err}</p>}
    </>
  )

  return (
    <>
      {files === null ? <p className="text-mute">Загружаю список «{param.label}»…</p>
        : onVary && param.compare
          ? <CompareSelectField param={enriched} value={value} onChange={onChange} vary={vary ?? null} onVary={onVary} word="модели" optionLabel={optionLabel} blocked={blocked}>{about}</CompareSelectField>
          : <SelectField param={enriched} value={value} onChange={onChange} optionLabel={optionLabel} blocked={blocked}>{about}</SelectField>}
    </>
  )
}
