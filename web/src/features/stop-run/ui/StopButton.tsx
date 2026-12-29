import { useState } from 'react'
import type { Run } from '@contract'
import { api, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'
import { IconClose, IconStop } from '@/shared/ui/icons'

/**
 * «Стоп»: сначала спрашивает на месте («Остановить? Готовое останется»), потом просит сервер. Прогон сначала
 * «останавливается», потом «остановлен» — это делает сервер. На телефоне кнопка — значок, чтобы не съедать строку.
 * У того, что ещё не начинали, останавливать нечего: та же кнопка зовётся «Отменить».
 */
export function StopButton({ run, onDone, className = '', showLabel = false }: { run: Run; onDone?: () => void; className?: string; showLabel?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const can = ['queued', 'running', 'waiting_approval'].includes(run.status)
  const waits = run.status === 'queued' || run.status === 'waiting_approval'
  if (!can && run.status !== 'cancelling') return null

  async function stop() {
    setBusy(true); setError(null)
    try { await api.cancelRun(run.id); setAsk(false); onDone?.() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  if (ask) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2" role="group" aria-label={waits ? 'Подтверждение отмены' : 'Подтверждение остановки'}>
        <span className="text-[13px] max-sm:basis-full">{waits ? 'Отменить задание?' : 'Остановить? Готовое останется.'}{waits && run.doneSteps > 0 && ' Готовое останется.'}</span>
        <Button variant="danger" onClick={() => void stop()} disabled={busy}>{waits ? 'Да, отменить' : 'Да, остановить'}</Button>
        <Button onClick={() => setAsk(false)}>Оставить</Button>
        {error && <span role="alert" className="w-full text-[12px] text-st-fail">{error}</span>}
      </span>
    )
  }
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button variant="danger" method="cancelRun" className={className} aria-label={waits ? 'Отменить' : 'Стоп'} disabled={busy || run.status === 'cancelling'} onClick={() => setAsk(true)}>
        {waits ? <IconClose size={14} /> : <IconStop size={14} />}
        <span className={showLabel ? '' : 'hidden sm:inline'}>{run.status === 'cancelling' ? 'Останавливается…' : waits ? 'Отменить' : 'Стоп'}</span>
      </Button>
      {error && <span role="alert" className="text-[12px] text-st-fail">{error}</span>}
    </span>
  )
}
