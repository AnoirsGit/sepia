import { useState } from 'react'
import type { RunDetail } from '@contract'
import { api, errorText } from '@/shared/api'
import { Button } from '@/shared/ui/Button'
import { Notice } from '@/shared/ui/Panel'
import { formatDuration } from '@/shared/lib/format'
import { lastAsk } from '../lib/ask'

/**
 * Согласие на цену. Сервер спросил: «нужно столько-то секунд карты, разрешено столько-то» — человек отвечает на
 * этот вопрос, и ответ привязан к его отпечатку (`paramsHash`). Если запуск с тех пор изменился (поправили граф,
 * заменили файл), сервер откажет и задаст вопрос заново — панель перечитает прогон и покажет новый.
 */
export function ApprovePanel({ detail, onDone }: { detail: RunDetail; onDone?: () => void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ask = lastAsk(detail)
  if (detail.run.status !== 'waiting_approval') return null
  if (!ask) return <Notice>Прогон ждёт согласия на цену.</Notice>

  async function approve() {
    if (!ask) return
    setBusy(true); setError(null)
    try { await api.approveRun(detail.run.id, ask.paramsHash) } catch (e) { setError(errorText(e)) } finally { setBusy(false); onDone?.() }
  }

  const more = Math.max(0, ask.credits - ask.spent)
  return (
    <Notice>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-ink">
            <span className="text-st-approval">Ждёт согласия:</span> {ask.reason}.
          </p>
          <p className="mt-1 text-[13px] text-mute">
            {ask.spent > 0
              ? <>Уже списано <span className="num">{formatDuration(ask.spent)}</span>, нужно ещё ~<span className="num">{formatDuration(more)}</span>. </>
              : <>Нужно ~<span className="num">{formatDuration(ask.credits)}</span> карты. </>}
            Разрешено было <span className="num">{formatDuration(ask.budget)}</span>.
          </p>
        </div>
        <Button variant="primary" method="approveRun" disabled={busy} onClick={() => void approve()}>
          Разрешить до {formatDuration(ask.credits)}
        </Button>
      </div>
      {error && <p role="alert" className="mt-2 text-[12px] text-st-fail">{error}</p>}
    </Notice>
  )
}
