import { useMemo, useState } from 'react'
import { usePipelines } from '@/entities/pipeline/model/store'
import { variantsOf } from '@/entities/pipeline/lib/groups'
import { carryVariant } from '../model/variants'
import { VariantSwitch } from './VariantSwitch'
import { useNavigate } from 'react-router'
import type { Pipeline } from '@contract'
import { api, DEFAULT_BUDGET, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'
import { Notice, Panel } from '@/shared/ui/Panel'
import { countWord, formatDuration } from '@/shared/lib/format'
import { buildRequest, defaultValues, loadSave, missingFields, rememberSave, stepsFormula, type Draft } from '../model/request'
import { countEdits } from '../model/nodes'
import { useQuote } from '../model/useQuote'
import { ParamFieldList } from './ParamFieldList'
import { PresetPicker } from './PresetPicker'
import { SaveBlock } from './SaveBlock'

/** Форма строится из `params` описания пайплайна: новый пайплайн не требует нового кода. */
export function NewRunForm({ pipeline, initial, onSwitch }: { pipeline: Pipeline; initial?: Draft; onSwitch?: (pipelineId: string, draft: Draft) => void }) {
  const nav = useNavigate()
  const all = usePipelines((s) => s.pipelines)
  const [draft, setDraft] = useState<Draft>(() => initial ?? ({ values: defaultValues(pipeline), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: loadSave(pipeline.id) }))
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = missingFields(pipeline, draft)
  const req = useMemo(() => (missing.length ? null : buildRequest(pipeline, draft)), [pipeline, draft, missing.length])
  const { quote, error: quoteError } = useQuote(req)

  const over = quote ? quote.credits > DEFAULT_BUDGET : false
    
  async function submit() {
    if (!req || !quote) return
    setSending(true); setError(null)
    try {
      // Подтверждение цены пока не нужно, поэтому «дорого» — предупреждение, а не запрет:
      // лимит прогона поднимаем до оценки, и прогон встаёт в очередь сразу.
      const run = await api.createRun({ ...req, budgetCredits: Math.max(DEFAULT_BUDGET, quote.credits) })
      nav(`/runs/${run.id}`)
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="flex flex-col gap-4">
      <VariantSwitch variants={variantsOf(all, pipeline)} current={pipeline} onPick={(to) => onSwitch?.(to.id, carryVariant(pipeline, to, draft, () => pipeline.lora?.family))} />
      {pipeline.presets?.length ? <PresetPicker pipeline={pipeline} draft={draft} onChange={setDraft} /> : null}

      <ParamFieldList pipeline={pipeline} draft={draft} setDraft={setDraft} onSwitch={onSwitch} />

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

        {countEdits(draft.nodes) > 0 && <p className="mt-2 text-[13px] text-accent">изменено в нодах: {countEdits(draft.nodes)}</p>}

        {over && quote && (
          <p className="mt-3 rounded border border-st-cancelling/60 p-3 text-st-cancelling" role="status">
            Дорого: {formatDuration(quote.seconds)} при обычных {formatDuration(DEFAULT_BUDGET)}. Запуск всё равно пойдёт сразу.
          </p>
        )}
      </Panel>

      {error && <Notice tone="error">{error}</Notice>}
      <div>
        <Button type="submit" variant="primary" method="createRun" disabled={!quote || sending} className="w-full sm:w-auto">
          {sending ? 'Ставлю…' : 'Поставить в очередь'}
        </Button>
      </div>
    </form>
  )
}
