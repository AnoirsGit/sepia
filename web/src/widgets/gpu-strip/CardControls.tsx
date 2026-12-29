import { useState } from 'react'
import { useExecutor } from '@/entities/executor/model/store'
import { controlsOf, holdPresets, parseClock } from '@/entities/executor/lib/strip'

/** «Запустить», «Играю до …» с готовыми сроками и своим временем, «Снять паузу». Ставить задания они не мешают. */
export function CardControls() {
  const ex = useExecutor((s) => s.executor)
  const busy = useExecutor((s) => s.busy)
  const failed = useExecutor((s) => s.failed)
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
      {can.start && <button type="button" disabled={busy} onClick={() => void start()} title="Поднять ComfyUI сейчас, не дожидаясь задания" className="btn">Запустить</button>}
      {can.hold && <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} title="Отдать карту игре или другой программе: задания подождут" className="btn">Играю до …</button>}
      {can.release && <button type="button" disabled={busy} onClick={() => void release()} className="btn">Снять паузу</button>}
      {failed && <p role="alert" className="w-full text-[13px] text-st-fail">Не получилось: {failed}</p>}
      {open && can.hold && (
        <div role="group" aria-label="До какого часа карта занята" className="w-full max-w-xs">
          <p className="pb-1 text-[12px] text-mute">Карта освободится, задания подождут.</p>
          {holdPresets(now).map((p) => <button key={p.id} type="button" onClick={() => pick(p.until)} className="menu-item">{p.label}</button>)}
          <form className="mt-1.5 flex items-center gap-2" onSubmit={(e) => { e.preventDefault(); if (parsed) pick(parsed) }}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} inputMode="numeric" placeholder="своё время, 23:30" aria-label="Своё время, часы и минуты" className="field num flex-1" />
            <button type="submit" disabled={!parsed} className="btn">Пауза</button>
          </form>
        </div>
      )}
    </div>
  )
}
