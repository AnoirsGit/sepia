import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { usePipelines } from '@/entities/pipeline/model/store'
import { FEED_LIMIT, useRuns } from '@/entities/run/model/store'
import { useTasks } from '@/entities/task/model/store'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { useLightbox } from '@/features/lightbox/model/store'
import { afterLayers, useLayer } from '@/shared/lib/useLayer'
import { IconClose, IconSearch } from '@/shared/ui/icons'
import { buildCommands } from '../lib/commands'
import { findCommands, isOpenKey, stepIndex, type Command } from '../lib/search'

/** Поиск по sepia (Ctrl+K): что сделать, какой моделью, последние работы и страницы. */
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
      // Окно выбора под поиском осталось бы открытым и после перехода на другую страницу — закрываем его первым.
      if (open) hide()
      else afterLayers(show)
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
  const close = useLayer(onClose) // Esc и «назад» на телефоне
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const { tasks, load } = useTasks()
  useEffect(() => { void load() }, [load])
  const [q, setQ] = useState('')
  const [at, setAt] = useState(0)
  const active = useRef<HTMLLIElement>(null)

  const all = useMemo(() => buildCommands({ tasks, pipelines, runs, pages }), [tasks, pipelines, runs, pages])
  const shown = useMemo(() => findCommands(all, q), [all, q])
  const cur = Math.min(at, Math.max(0, shown.length - 1))
  useEffect(() => { active.current?.scrollIntoView({ block: 'nearest' }) }, [cur, q])

  // Окно положило в историю свою запись — новая страница встаёт на её место: иначе первое «назад» ничего бы не делало.
  const go = (c: Command | undefined) => {
    if (!c) return
    nav(c.to, { replace: !!(history.state as { sepiaSheet?: boolean } | null)?.sepiaSheet })
    onClose()
  }

  // В body, а не в шапке: у шапки свой слой, и окна страницы легли бы поверх поиска.
  return createPortal(
    <div className="fixed inset-0 z-50 flex justify-center bg-black/50 p-3 md:pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div role="dialog" aria-modal="true" aria-label="Поиск" className="pop flex h-fit max-h-[min(76dvh,38rem)] w-full max-w-xl flex-col overflow-hidden">
        <div className="flex items-center gap-2.5 border-b border-line pl-4 pr-2 text-mute">
          <IconSearch />
          <input
            autoFocus value={q} onChange={(e) => { setQ(e.target.value); setAt(0) }}
            role="combobox" aria-expanded aria-controls={`${id}-list`} aria-activedescendant={shown[cur] ? `${id}-${cur}` : undefined} aria-label="Что найти"
            placeholder="Задача, модель, работа или страница" autoComplete="off" spellCheck={false}
            className="min-h-12 min-w-0 flex-1 bg-transparent text-[14px] text-ink outline-none placeholder:text-mute"
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setAt(stepIndex(cur, shown.length, e.key === 'ArrowDown' ? 1 : -1)) }
              else if (e.key === 'Enter') { e.preventDefault(); go(shown[cur]) }
              else if (e.key === 'Tab') e.preventDefault() // в окне одно поле: фокусу некуда уходить
            }}
          />
          {/* Клавиши Esc у телефона нет — там крестик под палец. */}
          <button type="button" tabIndex={-1} onClick={close} aria-label="Закрыть" className="grid min-h-11 min-w-11 cursor-pointer place-items-center hover:text-ink">
            <span aria-hidden className="kbd max-md:hidden">Esc</span><span aria-hidden className="md:hidden"><IconClose /></span>
          </button>
        </div>
        <ul id={`${id}-list`} role="listbox" aria-label="Найдено" className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {shown.map((c, i) => (
            <li key={c.id} ref={i === cur ? active : undefined} role="presentation">
              {c.group !== shown[i - 1]?.group && <div className={`px-2.5 pb-1 text-[12px] text-mute ${i ? 'pt-3' : 'pt-1.5'}`}>{c.group}</div>}
              <button type="button" id={`${id}-${i}`} role="option" tabIndex={-1} aria-selected={i === cur} onMouseMove={() => { if (i !== cur) setAt(i) }} onClick={() => go(c)} className="menu-item">
                {c.icon && <span aria-hidden className="shrink-0 text-mute"><TaskIcon id={c.icon} size={16} /></span>}
                <span className="min-w-0 flex-1 truncate">{c.label}{c.hint && <span className="ml-2 text-[12px] text-mute">{c.hint}</span>}</span>
                {c.note && <span className="num max-w-[45%] shrink-0 truncate text-[12px] text-mute">{c.note}</span>}
              </button>
            </li>
          ))}
          {shown.length === 0 && <li className="px-2.5 py-6 text-center text-[13px] text-mute">Ничего не нашлось. Ищу по задачам, моделям, страницам и последним {FEED_LIMIT} прогонам — остальные в «Работах».</li>}
        </ul>
      </div>
    </div>,
    document.body,
  )
}
