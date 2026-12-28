import { useEffect, useRef, useState } from 'react'
import { useRuns } from '@/entities/run/model/store'
import { useExecutor } from '@/entities/executor/model/store'
import { controlsOf, holdPresets, parseClock, stripOf } from '@/entities/executor/lib/strip'
import { formatDuration, formatGb, isSameLocalDay } from '@/shared/lib/format'
import { IconChevronDown } from '@/shared/ui/icons'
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
  return (
    <div className="flex flex-wrap gap-2">
      {can.start && <button type="button" disabled={busy} onClick={() => void start()} className="btn btn-primary">Запустить</button>}
      {can.hold && <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="btn">Играю до …</button>}
      {can.release && <button type="button" disabled={busy} onClick={() => void release()} className="btn">Снять паузу</button>}
      {open && can.hold && (
        <div role="group" aria-label="До какого часа играешь" className="w-full">
          {holdPresets(now).map((p) => (
            <button key={p.id} type="button" onClick={() => pick(p.until)} className="menu-item">{p.label}</button>
          ))}
          <form className="mt-1.5 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (parsed) pick(parsed) }}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="numeric" placeholder="своё время, 23:30" aria-label="Своё время, часы и минуты" className="field num flex-1" />
            <button type="submit" disabled={!parsed} className="btn">Пауза</button>
          </form>
        </div>
      )}
    </div>
  )
}

/**
 * Состояние карты в шапке: точка, слово и память; нажал — причина, кнопки и строки про очередь. Одинаково на компьютере
 * и на телефоне: раньше кнопки прятались в боковой панели и на телефоне до них было два нажатия.
 */
export function GpuMenu() {
  const gpu = useRuns((s) => s.gpu)
  const runs = useRuns((s) => s.runs)
  const { ex, strip } = useStrip()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus() } }
    window.addEventListener('mousedown', out); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc) }
  }, [open])

  // «Сегодня минут карты» = потраченные кредиты прогонов за сегодня (1 кредит = 1 с).
  const now = Date.now()
  const todaySec = runs.filter((r) => isSameLocalDay(r.createdAt, now)).reduce((a, r) => a + r.spentCredits, 0)
  const up = gpu?.comfy === 'up'
  const vram = gpu && up && gpu.vramTotalMb != null && gpu.vramFreeMb != null ? `${formatGb(gpu.vramTotalMb - gpu.vramFreeMb)} из ${formatGb(gpu.vramTotalMb)} ГБ` : null
  const rows: Array<[string, string]> = gpu && up
    ? [...(vram ? [['Память', vram] as [string, string]] : []), ['Идёт', String(gpu.queueRunning)], ['Ждёт', String(gpu.queuePending)], ['Карта сегодня', formatDuration(todaySec)]]
    : [['Карта сегодня', formatDuration(todaySec)]]

  return (
    <div ref={box} className="relative min-w-0">
      <button type="button" aria-expanded={open} aria-haspopup="dialog" title={strip.line} onClick={() => setOpen((v) => !v)} className="btn !min-w-0 max-w-[44vw]">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${toneBg(strip.tone)} ${strip.pulse ? 'animate-pulse' : ''}`} />
        <span role="status" aria-label={`Состояние видеокарты: ${strip.line}`} className="num truncate">{strip.word}</span>
        {vram && <span className="num hidden text-mute lg:inline">{vram}</span>}
        <span className="-mr-1 text-mute"><IconChevronDown size={14} /></span>
      </button>
      {open && (
        <div role="dialog" aria-label="Видеокарта" className="pop absolute right-0 top-full z-40 mt-1.5 w-72 max-w-[calc(100vw-1.5rem)] text-[13px]">
          <div className="border-b border-line px-4 py-3">
            <div className={`num ${toneText(strip.tone)}`}>{strip.word}</div>
            {strip.detail && ex?.state !== 'ready' && <div className="mt-0.5 break-words text-mute">{strip.detail}</div>}
          </div>
          <dl className="m-0 flex flex-col gap-1.5 px-4 py-3">
            {rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4"><dt className="text-mute">{k}</dt><dd className="num m-0">{v}</dd></div>)}
          </dl>
          <div className="border-t border-line px-4 py-3 empty:hidden"><Controls /></div>
        </div>
      )}
    </div>
  )
}
