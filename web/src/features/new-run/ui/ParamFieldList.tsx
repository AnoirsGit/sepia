import type { Dispatch, SetStateAction } from 'react'
import type { Pipeline, PipelineParam } from '@contract'
import { compareParam, editValue, presetKeys, type Draft } from '../model/request'
import { MediaField } from './MediaField'
import { LoraSection } from './LoraSection'
import { ModelField } from './ModelField'
import { LoraField } from './LoraField'
import { appendTrigger } from '../model/loras'
import { NodesSection } from './NodesSection'
import { CompareSelectField, FieldFrame, IntField, SeedField, SelectField, TextField } from './ParamFields'

/**
 * Поля пайплайна по его описанию — общие для подробной формы и для «Настроек» в панели задания.
 * `skip` убирает поля, которые экран показывает сам (например, загрузку файлов); `bare` — только поля, без LoRA и нод графа.
 */
export function ParamFieldList({ pipeline, draft, setDraft, skip, bare = false, onSwitch }: {
  pipeline: Pipeline; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; skip?: (p: PipelineParam) => boolean
  bare?: boolean
  /** Перейти на другой пайплайн вместе с черновиком (LoRA другого семейства); без него кнопки «Открыть в …» нет. */
  onSwitch?: (pipelineId: string, draft: Draft) => void
}) {
  const set = (name: string, v: string | number) => setDraft((d) => editValue(pipeline, d, name, v))
  const fromStyle = presetKeys(pipeline, draft)
  const styleCompare = draft.vary?.param === 'preset' // при сравнении стилей эти поля у каждого стиля свои
  const promptParam = pipeline.params.find((p) => p.name === 'prompt' && p.type === 'text')
  const visible = pipeline.params.filter((prm) => !skip?.(prm))
  // Кодировщик и VAE — тонкая настройка: свёрнуты в «Дополнительно», основная модель остаётся на виду.
  const isAdvanced = (prm: PipelineParam) => prm.type === 'model' && (prm.kind === 'text_encoder' || prm.kind === 'vae')
  const main = visible.filter((prm) => !isAdvanced(prm))
  const advanced = visible.filter(isAdvanced)
  const field = (prm: PipelineParam) => (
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
          case 'model':
            return (
              <ModelField
                key={prm.name} param={prm} value={String(draft.values[prm.name] ?? prm.default ?? '')} onChange={(v) => set(prm.name, v)}
                vary={draft.vary?.param === prm.name ? draft.vary.values : null}
                onVary={(vals) => setDraft((d) => ({ ...d, vary: vals ? { param: prm.name, values: vals as string[] } : null }))}
              />
            )
          case 'lora':
            return (
              <LoraField
                key={prm.name} param={prm} value={String(draft.values[prm.name] ?? prm.default ?? '')} onChange={(v) => set(prm.name, v)}
                onTrigger={promptParam ? (word) => set(promptParam.name, appendTrigger(String(draft.values[promptParam.name] ?? ''), word)) : undefined}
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
  )
  return (
    <>
      {styleCompare && <p className="text-[12px] text-mute">При сравнении стилей эти поля у каждого стиля свои — серые поля менять нельзя.</p>}
      {main.map(field)}
      {advanced.length > 0 && (
        <details>
          <summary className="fold text-[13px]">Дополнительно <span className="text-mute">— текстовый кодировщик, VAE</span></summary>
          <div className="mt-4 flex flex-col gap-5">{advanced.map(field)}</div>
        </details>
      )}

      {!bare && <LoraSection pipeline={pipeline} draft={draft} setDraft={setDraft} onSwitch={onSwitch} />}
      {/* У пайплайна-команды графа нет — открывать нечего. */}
      {!bare && !pipeline.runner && <NodesSection pipeline={pipeline} draft={draft} setDraft={setDraft} />}
    </>
  )
}
