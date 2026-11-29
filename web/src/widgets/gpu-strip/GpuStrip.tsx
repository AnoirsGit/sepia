import { useRuns } from '@/entities/run/model/store'
import { formatDuration, formatGb, isSameLocalDay } from '@/shared/lib/format'

/** Состояние карты: в боковой панели одной строкой (`compact` — только точка, когда панель свёрнута). */
export function GpuLine({ compact = false }: { compact?: boolean }) {
  const gpu = useRuns((s) => s.gpu)
  const runs = useRuns((s) => s.runs)
  const error = useRuns((s) => s.error)
  // «Сегодня минут карты» = потраченные кредиты прогонов за сегодня (1 кредит = 1 с).
  const now = Date.now()
  const todaySec = runs.filter((r) => isSameLocalDay(r.createdAt, now)).reduce((a, r) => a + r.spentCredits, 0)

  const down = gpu?.comfy === 'down'
  const unknown = !gpu
  const label = unknown ? (error ? 'нет связи с сервисом' : 'проверяю карту…') : down ? 'ComfyUI не отвечает' : 'ComfyUI работает'
  const dot = down ? 'bg-st-fail' : unknown ? 'bg-st-stopped' : 'bg-st-ok'
  const text = down ? 'text-st-fail' : unknown ? 'text-mute' : 'text-st-ok'
  const detail =
    gpu && !down
      ? `${gpu.device ?? 'карта'}${gpu.vramTotalMb != null && gpu.vramFreeMb != null ? ` · память ${formatGb(gpu.vramTotalMb - gpu.vramFreeMb)} из ${formatGb(gpu.vramTotalMb)} ГБ` : ''} · идёт ${gpu.queueRunning} · ждёт ${gpu.queuePending} · сегодня ${formatDuration(todaySec)} карты`
      : ''

  if (compact) {
    return (
      <div role="status" title={`${label}${detail ? ' · ' + detail : ''}`} className="flex justify-center py-2">
        <span aria-label={label} className={`size-2.5 rounded-full ${dot}`} />
      </div>
    )
  }
  return (
    <div role="status" aria-label="Состояние видеокарты" className="px-3 py-2 text-[12px] leading-snug">
      <div className={`flex items-center gap-1.5 font-medium ${text}`}>
        <span aria-hidden className={`size-2 rounded-full ${dot}`} />
        {label}
      </div>
      {gpu && !down && (
        <div className="num mt-0.5 text-mute">
          {gpu.vramTotalMb != null && gpu.vramFreeMb != null && <>{formatGb(gpu.vramTotalMb - gpu.vramFreeMb)}/{formatGb(gpu.vramTotalMb)} ГБ<br /></>}
          идёт {gpu.queueRunning} · ждёт {gpu.queuePending}
          <br />
          сегодня {formatDuration(todaySec)}
        </div>
      )}
    </div>
  )
}
