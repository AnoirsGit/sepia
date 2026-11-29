import { useRuns } from '@/entities/run/model/store'
import { formatDuration, formatGb, isSameLocalDay } from '@/shared/lib/format'

/** Полоса карты на всех экранах: занята ли карта — видно без кликов. */
export function GpuStrip() {
  const gpu = useRuns((s) => s.gpu)
  const runs = useRuns((s) => s.runs)
  const error = useRuns((s) => s.error)
  const now = Date.now()
  // «Сегодня минут карты» = потраченные кредиты прогонов за сегодня (1 кредит = 1 с).
  const todaySec = runs.filter((r) => isSameLocalDay(r.createdAt, now)).reduce((a, r) => a + r.spentCredits, 0)

  const down = gpu?.comfy === 'down'
  const unknown = !gpu
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-b border-line bg-panel px-4 py-2 text-[13px]" role="status" aria-label="Состояние видеокарты">
      <span className={`inline-flex items-center gap-1.5 font-medium ${down ? 'text-st-fail' : unknown ? 'text-mute' : 'text-st-ok'}`}>
        <span aria-hidden className={`size-2 rounded-full ${down ? 'bg-st-fail' : unknown ? 'bg-st-stopped' : 'bg-st-ok'}`} />
        {unknown ? (error ? 'нет связи с сервисом' : 'проверяю карту…') : down ? 'ComfyUI не отвечает' : 'ComfyUI работает'}
      </span>
      {gpu && !down && (
        <>
          {gpu.device && <span className="text-mute">· {gpu.device}</span>}
          {gpu.vramTotalMb != null && gpu.vramFreeMb != null && (
            <span className="text-mute">
              · память <span className="num text-ink">{formatGb(gpu.vramTotalMb - gpu.vramFreeMb)}</span> из <span className="num text-ink">{formatGb(gpu.vramTotalMb)}</span> ГБ
            </span>
          )}
          <span className="text-mute">· идёт <span className="num text-ink">{gpu.queueRunning}</span></span>
          {/* «Ждёт» включает и чужие задачи в очереди ComfyUI, поэтому может быть больше нашей очереди. */}
          <span className="text-mute">· ждёт <span className="num text-ink">{gpu.queuePending}</span></span>
          <span className="text-mute">· сегодня <span className="num text-ink">{formatDuration(todaySec)}</span> карты</span>
        </>
      )}
    </div>
  )
}
