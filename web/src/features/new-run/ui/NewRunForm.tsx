import { useEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import type { Pipeline } from '@contract'
import { api, errorText } from '@/shared/api'
import { launchRun, overBudget } from '@/features/approve-run/lib/launch'
import { Button } from '@/shared/ui/Button'
import { Notice } from '@/shared/ui/Panel'
import { countWord, formatDuration } from '@/shared/lib/format'
import { buildRequest, defaultValues, loadSave, missingFields, rememberSave, stepsFormula, type Draft } from '../model/request'
import { countEdits } from '../model/nodes'
import { useQuote } from '../model/useQuote'
import { ParamFieldList } from './ParamFieldList'
import { PresetPicker } from './PresetPicker'
import { SaveBlock } from './SaveBlock'

/**
 * Форма строится из `params` описания пайплайна: новый пайплайн не требует нового кода. Какой пайплайн — решает выбор
 * «задача × модель» над формой (страница «Новый прогон»); ей форма сообщает свой черновик (`onDraft`), чтобы при смене
 * модели перенести его в другой пайплайн.
 */
export function NewRunForm({ pipeline, initial, onSwitch, onDraft }: {
  pipeline: Pipeline; initial?: Draft; onSwitch?: (pipelineId: string, draft: Draft) => void; onDraft?: (draft: Draft) => void
}) {
  const nav = useNavigate()
  const [draft, setDraft] = useState<Draft>(() => initial ?? ({ values: defaultValues(pipeline), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: loadSave(pipeline.id) }))
  useEffect(() => { onDraft?.(draft) }, [draft, onDraft])
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const missing = missingFields(pipeline, draft)
  const req = useMemo(() => (missing.length ? null : buildRequest(pipeline, draft)), [pipeline, draft, missing.length])
  const { quote, error: quoteError } = useQuote(req)

  const over = quote ? overBudget(quote) : false

  async function submit() {
    if (!req || !quote) return
    setSending(true); setError(null)
    try {
      // Лимит форма не трогает. Дороже лимита — кнопка называлась «Разрешить и поставить в очередь», и согласие
      // уходит на отпечаток показанной оценки; поменялось что-то по дороге — прогон ждёт согласия на своей странице.
      const run = await launchRun(api, req, quote)
      nav(`/runs/${run.id}`)
    } catch (e) {
      setError(errorText(e))
      setSending(false)
    }
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); void submit() }} className="flex flex-col gap-4">
      <div className="card form">
        {pipeline.presets?.length ? <PresetPicker pipeline={pipeline} draft={draft} onChange={setDraft} /> : null}
        <ParamFieldList pipeline={pipeline} draft={draft} setDraft={setDraft} onSwitch={onSwitch} />
      </div>

      <SaveBlock save={draft.save} compare={!!draft.vary} req={req} onChange={(save) => { rememberSave(pipeline.id, save); setDraft((d) => ({ ...d, save })) }} />

      {/* Цена и кнопка — рядом: человек соглашается на то число, которое стоит слева от кнопки. */}
      <div className="card flex flex-wrap items-center gap-x-6 gap-y-3 px-4 py-3 text-[13px]">
        <div className="min-w-0 flex-1 basis-72">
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

        {countEdits(draft.nodes) > 0 && <p className="mt-1 text-accent">изменено в нодах: {countEdits(draft.nodes)}</p>}

        {over && quote && (
          <p className="mt-1.5 text-st-cancelling" role="status">
            Это дороже лимита: ~{formatDuration(quote.seconds)} карты при лимите {formatDuration(quote.budget)}. Кнопка — согласие на этот запуск и до этой цены: поменяешь поле — оценка и согласие будут другими.
          </p>
        )}
        </div>
        <Button type="submit" variant="primary" method="createRun" disabled={!quote || sending} className="w-full sm:w-auto">
          {sending ? 'Ставлю…' : over ? 'Разрешить и поставить в очередь' : 'Поставить в очередь'}
        </Button>
      </div>
      {error && <Notice tone="error">{error}</Notice>}
    </form>
  )
}
