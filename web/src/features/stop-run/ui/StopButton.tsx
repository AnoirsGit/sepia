import { useState } from 'react'
import type { Run } from '@contract'
import { api, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'
import { IconStop } from '@/shared/ui/icons'

/**
 * «Стоп»: сначала спрашивает на месте («Остановить? Готовое останется»), потом просит сервер. Прогон сначала
 * «останавливается», потом «остановлен» — это делает сервер. На телефоне кнопка — значок, чтобы не съедать строку.
 */
export function StopButton({ run, onDone, className = '', showLabel = false }: { run: Run; onDone?: () => void; className?: string; showLabel?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [ask, setAsk] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const can = ['queued', 'running', 'waiting_approval'].includes(run.status)
  if (!can && run.status !== 'cancelling') return null

  async function stop() {
    setBusy(true); setError(null)
    try { await api.cancelRun(run.id); setAsk(false); onDone?.() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
  }

  if (ask) {
    return (
      <span className="inline-flex flex-wrap items-center gap-2" role="group" aria-label="Подтверждение остановки">
        <span className="text-[13px] max-sm:basis-full">Остановить? Готовое останется.</span>
        <Button variant="danger" onClick={() => void stop()} disabled={busy}>Остановить</Button>
        <Button onClick={() => setAsk(false)}>Нет</Button>
        {error && <span role="alert" className="w-full text-[12px] text-st-fail">{error}</span>}
      </span>
    )
  }
  return (
    <span className="inline-flex flex-col items-end gap-1">
      <Button variant="danger" method="cancelRun" className={className} aria-label="Стоп" disabled={busy || run.status === 'cancelling'} onClick={() => setAsk(true)}>
        <IconStop size={14} />
        <span className={showLabel ? '' : 'hidden sm:inline'}>{run.status === 'cancelling' ? 'Останавливается…' : 'Стоп'}</span>
      </Button>
      {error && <span role="alert" className="text-[12px] text-st-fail">{error}</span>}
    </span>
  )
}
