import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { useRuns } from '@/entities/run/model/store'
import { RUN_LABEL } from '@/entities/run/lib/status'
import { runTitle } from '@/entities/run/lib/summary'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { useLightbox } from '@/features/lightbox/model/store'
import { formatShortDate } from '@/shared/lib/format'
import { IconSearch } from '@/shared/ui/icons'
import { findCommands, isOpenKey, stepIndex, type Command } from '../lib/search'

/**
 * Поиск по sepia (Ctrl+K): страницы, запуск пайплайна, прогоны из ленты. Ничего не запускает само — только открывает
 * нужный экран, поэтому промах мимо строки ничего не стоит.
 */
export function CommandMenu({ pages }: { pages: Array<{ to: string; label: string }> }) {
  const [open, setOpen] = useState(false)
  // Откуда позвали: туда и возвращаем фокус при закрытии, с клавиатуры он иначе теряется. Не в уборке эффекта —
  // в режиме разработки React делает её сразу после открытия, и поле осталось бы без фокуса.
  const back = useRef<HTMLElement | null>(null)
  const show = () => { back.current = document.activeElement as HTMLElement | null; setOpen(true) }
  const hide = () => { setOpen(false); back.current?.focus?.() }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Поверх просмотра на весь экран не открываемся: стрелки там листают картинки.
      if (!isOpenKey(e) || useLightbox.getState().isOpen) return
      e.preventDefault()
      if (open) hide()
      else show()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
  return (
    <>
      <button type="button" onClick={show} aria-label="Найти" aria-haspopup="dialog" aria-keyshortcuts="Control+K"
        title="Найти: Ctrl+K" className="btn !min-w-0 !px-2.5 text-mute max-xl:!border-transparent max-xl:!bg-transparent xl:w-52 xl:justify-start">
        <IconSearch /><span className="hidden flex-1 text-left xl:inline">Найти</span><span aria-hidden className="kbd -mr-1 hidden xl:inline-grid">Ctrl K</span>
      </button>
      {open && <Dialog pages={pages} onClose={hide} />}
    </>
  )
}

function Dialog({ pages, onClose }: { pages: Array<{ to: string; label: string }>; onClose: () => void }) {
  const nav = useNavigate()
  const id = useId()
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const active = useRef<HTMLLIElement>(null)

  const all = useMemo<Command[]>(() => [
    ...pages.map((p): Command => ({ id: `p:${p.to}`, group: 'Страницы', label: p.label, to: p.to })),
    ...runs.map((r): Command => ({ id: `r:${r.id}`, group: 'Прогоны', label: runTitle(r, pipelineById(pipelines, r.pipelineId)), note: `${RUN_LABEL[r.status]}, ${formatShortDate(r.createdAt)}`, to: `/runs/${r.id}` })),
    ...pipelines.map((p): Command => ({ id: `n:${p.id}`, group: 'Запустить', label: p.title, note: p.kind === 'video' ? 'видео' : undefined, to: `/new?pipeline=${p.id}` })),
  ], [pages, runs, pipelines])
  const shown = useMemo(() => findCommands(all, q), [all, q])
  const cur = Math.min(at, Math.max(0, shown.length - 1))

  useEffect(() => {
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = overflow }
  }, [])
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }) }, [cur, q])

  const go = (c: Command | undefined) => { if (!c) return; onClose(); nav(c.to) }

  return (
    <div className="fixed inset-0 z-50 flex justify-center bg-black/50 p-3 md:pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div role="dialog" aria-modal="true" aria-label="Поиск" className="pop flex h-fit max-h-[min(70vh,34rem)] w-full max-w-xl flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 border-b border-line px-4 text-mute">
          <IconSearch />
          <input
            autoFocus value={q} onChange={(e) => { setQ(e.target.value); setAt(0) }}
            role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={shown[cur] ? `${id}-${cur}` : undefined} aria-label="Страница, пайплайн или прогон"
            placeholder="Страница, пайплайн или прогон" autoComplete="off" spellCheck={false}
            className="min-h-12 min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-mute"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(stepIndex(cur, shown.length, e.key === 'ArrowDown' ? 1 : -1)) }
              else if (e.key === 'Enter') { e.preventDefault(); go(shown[cur]) }
              else if (e.key === 'Escape') { e.preventDefault(); onClose() }
              else if (e.key === 'Tab') e.preventDefault() // в окне одно поле: фокусу некуда уходить
            }}
          />
          <button type="button" tabIndex={-1} onClick={onClose} className="kbd cursor-pointer hover:text-ink" aria-label="Закрыть">Esc</button>
        </div>
        <ul id={`${id}-list`} role="listbox" aria-label="Найдено" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {shown.map((c, i) => (
            <li key={c.id} ref={i === cur ? active : undefined} role="presentation">
              {c.group !== shown[i - 1]?.group && <div className={`px-2.5 pb-1 text-[12px] text-mute ${i ? 'pt-3' : 'pt-1.5'}`}>{c.group}</div>}
              <button type="button" id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === cur} onMouseMove={() => { if (i !== cur) setAt(i) }} onClick={() => go(c)} className="menu-item">
                <span className="min-w-0 flex-1 truncate">{c.label}</span>
                {c.note && <span className="num shrink-0 text-[12px] text-mute">{c.note}</span>}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2.5 py-6 text-center text-[13px] text-mute">Ничего не нашлось. Прогоны ищутся среди последних в ленте.</li>}
        </ul>
      </div>
    </div>
  )
}
