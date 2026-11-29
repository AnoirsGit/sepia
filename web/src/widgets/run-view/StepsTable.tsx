import type { RunDetail, Step } from '@contract'
import { StepStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { UNKNOWN_EXPLAIN } from '@/entities/run/lib/status'
import { currentProgress } from '@/entities/run/lib/summary'
import { formatDuration } from '@/shared/lib/format'

// Ключ показываем коротко, как в макете: «…a91f:1»; целиком — в подсказке и для копирования.
const shortKey = (k: string) => k.replace(/^.*?(.{4}:\d+)$/, '…$1')

export function StepsTable({ detail }: { detail: RunDetail }) {
  const progress = currentProgress(detail)
  return (
    <div className="overflow-x-auto rounded-md border border-line bg-panel">
      <table className="w-full min-w-[34rem] text-left">
        <thead className="text-[11px] uppercase tracking-widest text-mute">
          <tr className="border-b border-line">
            <th className="px-3 py-2 font-semibold">№</th>
            <th className="px-3 py-2 font-semibold">Шаг</th>
            <th className="px-3 py-2 font-semibold">Состояние</th>
            <th className="px-3 py-2 font-semibold">Время</th>
            <th className="px-3 py-2 font-semibold">Ключ</th>
          </tr>
        </thead>
        <tbody>
          {detail.steps.map((s) => <Row key={s.seq} s={s} progress={s.status === 'submitted' ? progress : null} />)}
        </tbody>
      </table>
    </div>
  )
}

function Row({ s, progress }: { s: Step; progress: number | null }) {
  return (
    <>
      <tr className="border-b border-line last:border-0">
        <td className="num px-3 py-2 text-mute">{s.seq}</td>
        <td className="px-3 py-2">
          generate
          {s.item != null && <span className="num ml-2 text-mute">{String(s.item)}</span>}
        </td>
        <td className="px-3 py-2">
          <StepStatusBadge status={s.status} />
          {progress != null && <span className="num ml-2 text-mute">{progress}%</span>}
        </td>
        <td className="num px-3 py-2 text-mute">{s.result ? formatDuration(s.result.seconds) : '—'}</td>
        <td className="num px-3 py-2 text-mute" title={s.idempotencyKey}>{shortKey(s.idempotencyKey)}</td>
      </tr>
      {s.status === 'unknown' && (
        <tr className="border-b border-line">
          <td />
          <td colSpan={4} className="px-3 pb-2 text-st-unknown">{UNKNOWN_EXPLAIN}</td>
        </tr>
      )}
      {s.status === 'failed' && s.error && (
        <tr className="border-b border-line">
          <td />
          <td colSpan={4} className="px-3 pb-2 text-st-fail">{s.error}</td>
        </tr>
      )}
    </>
  )
}
