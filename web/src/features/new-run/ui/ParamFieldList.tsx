import type { Dispatch, SetStateAction } from 'react'
import type { Pipeline, PipelineParam } from '@contract'
import { compareParam, editValue, presetKeys, type Draft } from '../model/request'
import { MediaField } from './MediaField'
import { LoraSection } from './LoraSection'
import { CompareSelectField, FieldFrame, IntField, SeedField, SelectField, TextField } from './ParamFields'

/**
 * Поля пайплайна по его описанию — общие для подробной формы и для «⚙ тонко» в полосе постановки.
 * `skip` убирает поля, которые экран показывает сам (например, загрузку файлов).
 */
export function ParamFieldList({ pipeline, draft, setDraft, skip, onSwitch }: {
  pipeline: Pipeline; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; skip?: (p: PipelineParam) => boolean
  /** Перейти на другой пайплайн вместе с черновиком (LoRA другого семейства); без него кнопки «Открыть в …» нет. */
  onSwitch?: (pipelineId: string, draft: Draft) => void
}) {
  const set = (name: string, v: string | number) => setDraft((d) => editValue(pipeline, d, name, v))
  const fromStyle = presetKeys(pipeline, draft)
  const styleCompare = draft.vary?.param === 'preset' // при сравнении стилей эти поля у каждого стиля свои
  return (
    <>
      {styleCompare && <p className="text-[12px] text-mute">При сравнении стилей эти поля у каждого стиля свои — серые поля менять нельзя.</p>}
      {pipeline.params.filter((prm) => !skip?.(prm)).map((prm) => (
        <FieldFrame key={prm.name} fromStyle={fromStyle.includes(prm.name)} locked={styleCompare && fromStyle.includes(prm.name)}>
          {(() => {
        const isEach = pipeline.each?.param === prm.name
        switch (prm.type) {
          case 'image':
          case 'video':
            return (
              <MediaField
                key={prm.name} param={prm} many={isEach} max={isEach ? pipeline.each!.max : undefined}
                value={draft.uploads[prm.name] ?? []}
                onChange={(u) => setDraft((d) => ({ ...d, uploads: { ...d.uploads, [prm.name]: u } }))}
              />
            )
          case 'text':
            return <TextField key={prm.name} param={prm} value={String(draft.values[prm.name] ?? '')} onChange={(v) => set(prm.name, v)} />
          case 'int':
            return <IntField key={prm.name} param={prm} value={Number(draft.values[prm.name] ?? prm.default ?? 0)} onChange={(v) => set(prm.name, v)} />
          case 'seed':
            return (
              <SeedField
                key={prm.name} param={prm} value={Number(draft.values[prm.name] ?? prm.default ?? 0)} onChange={(v) => set(prm.name, v)}
                count={isEach ? draft.seedCount : undefined} onCount={(n) => setDraft((d) => ({ ...d, seedCount: n }))} max={pipeline.each?.max}
              />
            )
          case 'select':
            if (compareParam(pipeline)?.name === prm.name) {
              return (
                <CompareSelectField
                  key={prm.name} param={prm} value={String(draft.values[prm.name] ?? prm.default ?? '')} onChange={(v) => set(prm.name, v)}
                  vary={draft.vary?.param === prm.name ? draft.vary.values : null} word={prm.name === 'model' ? 'модели' : 'варианты'}
                  onVary={(vals) => setDraft((d) => ({ ...d, vary: vals ? { param: prm.name, values: vals as string[] } : null }))}
                />
              )
            }
            return <SelectField key={prm.name} param={prm} value={String(draft.values[prm.name] ?? prm.default ?? '')} onChange={(v) => set(prm.name, v)} />
        }
          })()}
        </FieldFrame>
      ))}

      <LoraSection pipeline={pipeline} draft={draft} setDraft={setDraft} onSwitch={onSwitch} />
    </>
  )
}
