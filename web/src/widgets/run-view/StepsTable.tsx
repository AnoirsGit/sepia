import type { Preset, RunDetail, Step } from '@contract'
import { itemLabel, variantLabel } from '@/shared/lib/labels'
import { StepStatusBadge } from '@/entities/run/ui/RunStatusBadge'
import { UNKNOWN_EXPLAIN } from '@/entities/run/lib/status'
import { FAILURE_TEXT } from '@/entities/run/lib/failure'
import { stepSeconds } from '@/entities/run/lib/rows'
import { formatDuration } from '@/shared/lib/format'

// Ключ показываем коротко, как в макете: «…a91f:1»; целиком — в подсказке и для копирования.
const shortKey = (k: string) => k.replace(/^.*?(.{4}:\d+)$/, '…$1')

/** `live` — последний живой прогресс шага: step.progress не сохраняется и после переподключения не повторяется. */
export function StepsTable({ detail, presets, live }: { detail: RunDetail; presets?: Preset[]; live?: { seq: number; progress: number } | null }) {
  // Готово частично: упавшие шаги наверху, чтобы причину не искать среди готовых.
  const rows = detail.steps.slice().sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed') || a.seq - b.seq)
  return (
    <div className="card overflow-x-auto">
      <table className="tbl min-w-[36rem]">
        <thead>
          <tr><th className="w-12">№</th><th>Что считали</th><th>Состояние</th><th>Время</th><th>Ключ</th></tr>
        </thead>
        <tbody>
          {rows.map((s) => <Row key={s.seq} s={s} names={detail.run.itemNames} presets={presets} progress={s.status === 'submitted' && live?.seq === s.seq ? live.progress : null} />)}
        </tbody>
      </table>
    </div>
  )
}

function Row({ s, names, presets, progress }: { s: Step; names: Record<string, string> | undefined; presets: Preset[] | undefined; progress: number | null }) {
  const seconds = stepSeconds(s)
  // Шаг бывает и без входного файла (ролик из описания, шаг 10): тогда его узнают по одному варианту.
  const what = [s.item == null ? '' : typeof s.item === 'number' ? `сид ${s.item}` : itemLabel(names, s.item), s.variant == null ? '' : variantLabel(s.variant, presets)].filter(Boolean).join(' · ')
  return (
    <>
      <tr>
        <td className="num text-mute">{s.seq}</td>
        <td>
          {/* `generate` — у каждого шага, говорить о нём незачем; другой вид шага называем. */}
          <span className="num">{what || (s.kind === 'generate' ? 'весь прогон' : '')}</span>
          {s.kind !== 'generate' && <span className="ml-2 text-mute">{s.kind}</span>}
        </td>
        <td className="whitespace-nowrap">
          <StepStatusBadge status={s.status} />
          {progress != null && <span className="num ml-2 text-mute">{progress}%</span>}
        </td>
        <td className="num whitespace-nowrap text-mute">{seconds === null ? '—' : formatDuration(seconds)}</td>
        <td className="font-mono text-[12px] text-mute" title={s.idempotencyKey}>{shortKey(s.idempotencyKey)}</td>
      </tr>
      {s.status === 'unknown' && (
        <tr className="[&>td]:!border-t-0 [&>td]:!pt-0">
          <td />
          <td colSpan={4} className="text-st-unknown">{UNKNOWN_EXPLAIN}</td>
        </tr>
      )}
      {s.status === 'failed' && s.error && (
        <tr className="[&>td]:!border-t-0 [&>td]:!pt-0">
          <td />
          <td colSpan={4} className="text-st-fail">{s.failure && <span className="font-medium">{FAILURE_TEXT[s.failure].title}: </span>}{s.error}</td>
        </tr>
      )}
    </>
  )
}
