import { useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { useRuns } from '@/entities/run/model/store'
import { runTitle } from '@/entities/run/lib/summary'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { queueOf } from '@/entities/executor/lib/queue'
import { countWord, formatDuration, formatGb, isSameLocalDay } from '@/shared/lib/format'
import { IconChevronDown, IconChevronRight } from '@/shared/ui/icons'
import { toneBg, toneText } from '@/shared/ui/StateBadge'
import { CardControls } from './CardControls'
import { MemoryBar } from './MemoryBar'
import { useCard } from './useCard'

/**
 * Состояние карты в шапке: точка и слово, на широком экране ещё память; нажал — что это значит, что идёт, сколько ждёт
 * и кнопки. Подробная очередь — на странице «Видеокарта».
 */
export function GpuMenu() {
  const { strip, memory } = useCard()
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  const { pathname } = useLocation()
  useEffect(() => setOpen(false), [pathname])
  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); box.current?.querySelector('button')?.focus() } }
    window.addEventListener('mousedown', out); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc) }
  }, [open])

  return (
    <div ref={box} className="relative min-w-0">
      <button type="button" aria-expanded={open} aria-haspopup="dialog" title={`Видеокарта: ${strip.line}`} onClick={() => setOpen((v) => !v)} className="btn !min-w-0 max-w-[48vw]">
        <span aria-hidden className={`size-2 shrink-0 rounded-full ${toneBg(strip.tone)} ${strip.pulse ? 'animate-pulse' : ''}`} />
        <span role="status" aria-label={`Видеокарта: ${strip.line}`} className="num truncate">{strip.word}</span>
        {memory && <span className="num hidden text-mute xl:inline">{formatGb(memory.usedMb)} из {formatGb(memory.totalMb)} ГБ</span>}
        <span className="-mr-1 text-mute"><IconChevronDown size={14} /></span>
      </button>
      {open && <GpuPanel onGo={() => setOpen(false)} />}
    </div>
  )
}

function GpuPanel({ onGo }: { onGo: () => void }) {
  const { ex, strip, help, memory } = useCard()
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const now = Date.now()
  const { active, next, asking } = queueOf({ runs, pipelines, ex, queue: null, now })
  // «Считала сегодня» = потраченные кредиты прогонов за сегодня (1 кредит = 1 с).
  const today = runs.filter((r) => isSameLocalDay(r.createdAt, now)).reduce((a, r) => a + r.spentCredits, 0)
  const row = 'flex justify-between gap-4'
  return (
    <div role="dialog" aria-label="Видеокарта" className="pop absolute right-0 top-full z-40 mt-1.5 w-80 max-w-[calc(100vw-1.5rem)] text-[13px]">
      <div className="px-4 pb-3 pt-3.5">
        <div className={`num text-[14px] font-medium first-letter:uppercase ${toneText(strip.tone)}`}>{strip.word}</div>
        <p className="mt-0.5 break-words text-mute">{help}</p>
        {memory && <div className="mt-3"><MemoryBar memory={memory} /></div>}
      </div>
      {active.map(({ run, done, left }) => (
        <Link key={run.id} to={`/runs/${run.id}`} onClick={onGo} className="block border-t border-line px-4 py-3 hover:bg-raise">
          <span className="block truncate">{runTitle(run, pipelineById(pipelines, run.pipelineId))}</span>
          <span className="num mt-0.5 block text-[12px] text-mute">готово {run.doneSteps} из {run.steps}{left ? `, ещё ~${formatDuration(left)}` : ''}</span>
          <span aria-hidden className="bar mt-2 block"><span className="block" style={{ width: `${done}%` }} /></span>
        </Link>
      ))}
      <dl className="m-0 flex flex-col gap-1.5 border-t border-line px-4 py-3">
        <div className={row}><dt className="text-mute">В очереди</dt><dd className="num m-0">{next.length ? countWord(next.length, 'задание', 'задания', 'заданий') : 'пусто'}</dd></div>
        {asking.length > 0 && <div className={row}><dt className="text-mute">Ждут согласия на цену</dt><dd className="num m-0">{asking.length}</dd></div>}
        <div className={row}><dt className="text-mute">Считала сегодня</dt><dd className="num m-0">{formatDuration(today)}</dd></div>
      </dl>
      <div className="border-t border-line px-4 py-3 empty:hidden"><CardControls /></div>
      <Link to="/map" onClick={onGo} className="flex min-h-11 items-center justify-between rounded-b-[var(--r-lg)] border-t border-line px-4 hover:bg-raise">
        Открыть «Видеокарту» <span className="text-mute"><IconChevronRight size={14} /></span>
      </Link>
    </div>
  )
}
