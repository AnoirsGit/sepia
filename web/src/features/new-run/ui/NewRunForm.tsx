import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Pipeline } from '@contract'
import { api, DEFAULT_BUDGET, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'
import { Notice, Panel } from '@/shared/ui/Panel'
import { countWord, formatDuration } from '@/shared/lib/format'
import { buildRequest, compareParam, defaultValues, editValue, loadSave, missingFields, presetKeys, rememberSave, stepsFormula, type Draft } from '../model/request'
import { useQuote } from '../model/useQuote'
import { MediaField } from './MediaField'
import { PresetPicker } from './PresetPicker'
import { SaveBlock } from './SaveBlock'
import { CompareSelectField, FieldFrame, IntField, SeedField, SelectField, TextField } from './ParamFields'

/** Форма строится из `params` описания пайплайна: новый пайплайн не требует нового кода. */
export function NewRunForm({ pipeline }: { pipeline: Pipeline }) {
  const nav = useNavigate()
  const [draft, setDraft] = useState<Draft>(() => ({ values: defaultValues(pipeline), uploads: {}, seedCount: 1, vary: null, preset: null, save: loadSave(pipeline.id) }))
  // Хэш, для которого человек уже нажал «Разрешить». Поменял поле — хэш другой — согласие не действует.
  const [approvedHash, setApprovedHash] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = missingFields(pipeline, draft)
  const req = useMemo(() => (missing.length ? null : buildRequest(pipeline, draft)), [pipeline, draft, missing.length])
  const { quote, error: quoteError } = useQuote(req)

  const over = quote ? quote.credits > DEFAULT_BUDGET : false
  const approved = !!quote && approvedHash === quote.paramsHash
  const set = (name: string, v: string | number) => setDraft((d) => editValue(pipeline, d, name, v))
  const fromStyle = presetKeys(pipeline, draft)
  const styleCompare = draft.vary?.param === 'preset' // при сравнении стилей эти поля у каждого стиля свои

  async function submit() {
    if (!req || !quote) return
    setSending(true); setError(null)
    try {
      const run = await api.createRun({ ...req, budgetCredits: DEFAULT_BUDGET })
      // Дороже лимита: прогон встаёт «ждёт согласия», и согласие привязывается к хэшу этих параметров.
      if (run.status === 'waiting_approval') await api.approveRun(run.id, approvedHash ?? quote.paramsHash)
      nav(`/runs/${run.id}`)
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="flex flex-col gap-4">
      {pipeline.presets?.length ? <PresetPicker pipeline={pipeline} draft={draft} onChange={setDraft} /> : null}

      {pipeline.params.map((prm) => (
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

      <SaveBlock save={draft.save} compare={!!draft.vary} req={req} onChange={(save) => { rememberSave(pipeline.id, save); setDraft((d) => ({ ...d, save })) }} />

      <Panel className="p-3">
        {missing.length > 0 ? (
          <p className="text-mute">Не хватает: {missing.join(', ')}.</p>
        ) : quoteError ? (
          <p role="alert" className="text-st-fail">{quoteError}</p>
        ) : quote ? (
          <p className="num" aria-live="polite">
            Оценка: {req ? stepsFormula(pipeline, req, quote.steps) : countWord(quote.steps, 'шаг', 'шага', 'шагов')} · ~{formatDuration(quote.seconds)} карты ·{' '}
            <span className="font-sans text-mute">
              {quote.basis === 'manifest' ? 'по описанию пайплайна (своих замеров пока нет)' : `по ${countWord(quote.samples, 'прошлому прогону', 'прошлым прогонам', 'прошлым прогонам')}`}
            </span>
          </p>
        ) : (
          <p className="text-mute">Считаю оценку…</p>
        )}

        {over && quote && (
          <div className="mt-3 rounded border border-st-approval/60 p-3">
            <p className="font-medium text-st-approval">
              Это дороже лимита: <span className="num">{formatDuration(quote.seconds)}</span> при лимите <span className="num">{formatDuration(DEFAULT_BUDGET)}</span>. Разрешить этот прогон?
            </p>
            <p className="mt-1 text-[12px] text-mute">Согласие относится к этим параметрам: поменяешь поле — спрошу снова.</p>
            <div className="mt-2">
              {approved ? (
                <span className="font-medium text-st-ok">Разрешено для этих параметров</span>
              ) : (
                <Button type="button" method="approveRun" onClick={() => setApprovedHash(quote.paramsHash)}>Разрешить</Button>
              )}
            </div>
          </div>
        )}
      </Panel>

      {error && <Notice tone="error">{error}</Notice>}
      <div>
        <Button type="submit" variant="primary" method="createRun" disabled={!quote || sending || (over && !approved)} className="w-full sm:w-auto">
          {sending ? 'Ставлю…' : 'Поставить в очередь'}
        </Button>
      </div>
    </form>
  )
}
