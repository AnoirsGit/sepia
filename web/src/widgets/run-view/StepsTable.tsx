import type { Preset, RunDetail, Step } from '@contract'
import { itemLabel, variantLabel } from '@/shared/lib/labels'
import { StepStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { UNKNOWN_EXPLAIN } from '@/entities/run/lib/status'
import { FAILURE_TEXT } from '@/entities/run/lib/failure'
import { formatDuration } from '@/shared/lib/format'

// Ключ показываем коротко, как в макете: «…a91f:1»; целиком — в подсказке и для копирования.
const shortKey = (k: string) => k.replace(/^.*?(.{4}:\d+)$/, '…$1')

/** `live` — последний живой прогресс шага: step.progress не сохраняется и после переподключения не повторяется. */
export function StepsTable({ detail, presets, live }: { detail: RunDetail; presets?: Preset[]; live?: { seq: number; progress: number } | null }) {
  // Готово частично: упавшие шаги наверху, чтобы причину не искать среди готовых.
  const rows = detail.steps.slice().sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || a.seq - b.seq)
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
          {rows.map((s) => <Row key={s.seq} s={s} names={detail.run.itemNames} presets={presets} progress={s.status === 'submitted' && live?.seq === s.seq ? live.progress : null} />)}
        </tbody>
      </table>
    </div>
  )
}

function Row({ s, names, presets, progress }: { s: Step; names: Record<string, string> | undefined; presets: Preset[] | undefined; progress: number | null }) {
  return (
    <>
      <tr className="border-b border-line last:border-0">
        <td className="num px-3 py-2 text-mute">{s.seq}</td>
        <td className="px-3 py-2">
          generate
          {s.item != null && <span className="num ml-2 text-mute">{itemLabel(names, s.item)}{s.variant != null ? ` · ${variantLabel(s.variant, presets)}` : ''}</span>}
        </td>
        <td className="px-3 py-2">
          <StepStatusBadge status={s.status} />
          {progress != null && <span className="num ml-2 text-mute">{progress}%</span>}
        </td>
        <td className="num px-3 py-2 text-mute">{s.result ? formatDuration(s.result.gpuSeconds) : '—'}</td>
        <td className="px-3 py-2 font-mono text-mute" title={s.idempotencyKey}>{shortKey(s.idempotencyKey)}</td>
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
          <td colSpan={4} className="px-3 pb-2 text-st-fail">{s.failure && <span className="font-medium">{FAILURE_TEXT[s.failure].title}: </span>}{s.error}</td>
        </tr>
      )}
    </>
  )
}
