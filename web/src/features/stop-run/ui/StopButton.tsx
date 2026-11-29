import { useState } from 'react'
import type { Run } from '@contract'
import { api, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'

/** «Стоп»: прогон сначала «останавливается», потом «остановлено» — это делает сервер, кнопка лишь просит. */
export function StopButton({ run, onDone, className = '' }: { run: Run; onDone?: () => void; className?: string }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const can = ['queued', 'running', 'waiting_approval'].includes(run.status)
  if (!can && run.status !== 'cancelling') return null
  return (
    <span className={`inline-flex flex-col items-end gap-1 ${className.includes('w-full') ? 'w-full' : ''}`}>
      <Button
        variant="danger" method="cancelRun" className={className}
        disabled={busy || run.status === 'cancelling'}
        onClick={async () => {
          setBusy(true); setError(null)
          try { await api.cancelRun(run.id); onDone?.() } catch (e) { setError(errorText(e)) } finally { setBusy(false) }
        }}
      >
        {run.status === 'cancelling' ? 'Останавливается…' : 'Стоп'}
      </Button>
      {error && <span role="alert" className="text-[12px] text-st-fail">{error}</span>}
    </span>
  )
}
