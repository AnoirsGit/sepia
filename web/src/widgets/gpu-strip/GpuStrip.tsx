import { useEffect, useState } from 'react'
import { useRuns } from '@/entities/run/model/store'
import { useExecutor } from '@/entities/executor/model/store'
import { controlsOf, holdPresets, parseClock, stripOf } from '@/entities/executor/lib/strip'
import { formatDuration, formatGb, isSameLocalDay } from '@/shared/lib/format'
import { toneBg, toneText } from '@/shared/ui/StateBadge'

/** Секундомер для «запускается… 0:23» и «пауза до …»: перерисовка раз в секунду, только пока это нужно. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  return now
}

function useStrip() {
  const ex = useExecutor((s) => s.executor)
  const error = useExecutor((s) => s.error)
  const now = useNow(ex?.state === 'starting' || ex?.state === 'held')
  return { ex, strip: stripOf(ex, now, error) }
}

/** Кнопки полосы: «Запустить», «Играю до …» с готовыми сроками и своим временем, «Снять паузу». Постановку прогонов не блокируют. */
function Controls() {
  const { ex } = useStrip()
  const busy = useExecutor((s) => s.busy)
  const { start, hold, release } = useExecutor.getState()
  const [open, setOpen] = useState(false)
  const [custom, setCustom] = useState('')
  const can = controlsOf(ex)
  if (!can.start && !can.hold && !can.release) return null
  const now = new Date()
  const parsed = custom ? parseClock(custom, now) : null
  const pick = (until: Date) => { setOpen(false); setCustom(''); void hold(until) }
  const btn = 'min-h-9 cursor-pointer rounded border border-line px-2.5 py-1 text-[12px] font-medium text-ink hover:bg-raise disabled:cursor-not-allowed disabled:opacity-50'
  return (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {can.start && <button type="button" disabled={busy} onClick={() => void start()} className={`${btn} border-accent text-accent`}>Запустить</button>}
      {can.hold && <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className={btn}>Играю до …</button>}
      {can.release && <button type="button" disabled={busy} onClick={() => void release()} className={btn}>Снять паузу</button>}
      {open && can.hold && (
        <div role="group" aria-label="До какого часа играешь" className="mt-1 flex w-full flex-col gap-1 rounded-md border border-line bg-raise p-2">
          {holdPresets(now).map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p.until)} className="min-h-9 cursor-pointer rounded px-2 py-1 text-left text-[12px] hover:bg-panel">{p.label}</button>
          ))}
          <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); if (parsed) pick(parsed) }}>
            <input
              value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="numeric" placeholder="своё время, 23:30" aria-label="Своё время, часы и минуты"
              className="num min-h-9 min-w-0 flex-1 rounded border border-line bg-panel px-2 text-[12px]"
            />
            <button type="submit" disabled={!parsed} className={btn}>ОК</button>
          </form>
        </div>
      )}
    </div>
  )
}

/** Состояние карты: в боковой панели — слово, причина, кнопки и строки про память и очередь (`compact` — только точка). */
export function GpuLine({ compact = false }: { compact?: boolean }) {
  const gpu = useRuns((s) => s.gpu)
  const runs = useRuns((s) => s.runs)
  const { ex, strip } = useStrip()
  // «Сегодня минут карты» = потраченные кредиты прогонов за сегодня (1 кредит = 1 с).
  const now = Date.now()
  const todaySec = runs.filter((r) => isSameLocalDay(r.createdAt, now)).reduce((a, r) => a + r.spentCredits, 0)
  const up = gpu?.comfy === 'up'

  if (compact) {
    return (
      <div role="status" title={strip.line} className="flex justify-center py-2">
        <span aria-label={strip.line} className={`size-2.5 rounded-full ${toneBg(strip.tone)} ${strip.pulse ? 'animate-pulse' : ''}`} />
      </div>
    )
  }
  return (
    <div className="px-3 py-2 text-[12px] leading-snug">
      <div role="status" aria-label="Состояние видеокарты">
        <div className={`flex items-center gap-1.5 font-medium ${toneText(strip.tone)}`}>
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${toneBg(strip.tone)} ${strip.pulse ? 'animate-pulse' : ''}`} />
          <span className="num">{strip.word}</span>
        </div>
        {strip.detail && ex?.state !== 'ready' && <div className="mt-0.5 break-words text-mute">{strip.detail}</div>}
      </div>
      <Controls />
      {gpu && up && (
        <div className="num mt-2 text-mute">
          {gpu.vramTotalMb != null && gpu.vramFreeMb != null && <>{formatGb(gpu.vramTotalMb - gpu.vramFreeMb)}/{formatGb(gpu.vramTotalMb)} ГБ<br /></>}
          идёт {gpu.queueRunning} · ждёт {gpu.queuePending}
          <br />
          сегодня {formatDuration(todaySec)}
        </div>
      )}
    </div>
  )
}

/** Слово состояния в шапке телефона: точка и короткое слово, остальное — в меню. */
export function GpuBadge() {
  const { strip } = useStrip()
  return (
    <div role="status" title={strip.line} className="flex min-w-0 max-w-[44vw] items-center gap-1.5 text-[12px] font-medium">
      <span aria-hidden className={`size-2 shrink-0 rounded-full ${toneBg(strip.tone)} ${strip.pulse ? 'animate-pulse' : ''}`} />
      <span className={`num truncate ${toneText(strip.tone)}`}>{strip.word}</span>
    </div>
  )
}
