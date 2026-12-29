import { useEffect, useState, type ReactNode } from 'react'
import { Link, NavLink, useLocation } from 'react-router'
import { runTitle } from '@/entities/run/lib/summary'
import { useRuns } from '@/entities/run/model/store'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { Lightbox } from '@/features/lightbox/ui/Lightbox'
import { CommandMenu } from '@/widgets/command-menu/ui/CommandMenu'
import { GpuMenu } from '@/widgets/gpu-strip/GpuStrip'
import { DemoBanner } from '@/widgets/demo-banner/DemoBanner'
import { IconClose, IconCompare, IconExternal, IconJournal, IconMap, IconMenu, IconPin, IconPipeline, IconQueue } from '@/shared/ui/icons'
import { crumbsOf } from './crumbs'

const NAV = [
  { to: '/', label: 'Лента', end: true, icon: <IconQueue size={18} /> },
  { to: '/map', label: 'Карта', icon: <IconMap size={18} /> },
  { to: '/compare', label: 'Сравнение', icon: <IconCompare size={18} /> },
  { to: '/journal', label: 'Журнал', icon: <IconJournal size={18} /> },
  { to: '/actions', label: 'Все действия', icon: <IconPipeline size={18} /> },
]
/** В поиске страниц больше, чем в меню: форма и каталог спрятаны в «Все действия», а найти их можно сразу. */
const PAGES = [...NAV.map(({ to, label }) => ({ to, label })), { to: '/new', label: 'Подробная форма' }, { to: '/pipelines', label: 'Пайплайны' }]

// Ссылка на атлас — только если адрес задан в окружении: хоста в коде нет.
const ATLAS_URL = import.meta.env.VITE_ATLAS_URL

/** Панель закреплена раскрытой. По умолчанию — полоса значков, которая раскрывается под мышью и с клавиатуры. */
function readPinned(): boolean {
  try { return localStorage.getItem('sepia.sidebar') === 'open' } catch { return false }
}

function Logo() {
  return <span className="grid size-6 shrink-0 place-items-center rounded-[5px] bg-accent text-[13px] font-semibold text-accent-ink" aria-hidden>S</span>
}

const ITEM = 'flex h-9 items-center gap-3 overflow-hidden whitespace-nowrap rounded-md pl-[9px] pr-3 text-[13px] pointer-coarse:h-11'

/** Меню разделов. `fold` — подписи прячутся, пока полоса узкая; место значка при раскрытии не меняется. */
function Nav({ fold, onNavigate }: { fold: boolean; onNavigate?: () => void }) {
  const word = fold ? 'opacity-0 transition-opacity duration-100 group-hover/side:opacity-100 group-has-focus-visible/side:opacity-100' : ''
  return (
    <nav aria-label="Разделы" className="min-h-0 flex-1 overflow-y-auto overflow-x-hidden p-1.5">
      <ul className="flex flex-col gap-0.5">
        {NAV.map((n) => (
          <li key={n.to}>
            <NavLink to={n.to} end={n.end} onClick={onNavigate} className={({ isActive }) => `${ITEM} ${isActive ? 'bg-press text-ink' : 'text-mute hover:bg-raise hover:text-ink'}`}>
              {n.icon}<span className={word}>{n.label}</span>
            </NavLink>
          </li>
        ))}
        {ATLAS_URL && (
          <li className="mt-1.5 border-t border-line pt-1.5">
            <a href={ATLAS_URL} target="_blank" rel="noreferrer" className={`${ITEM} text-mute hover:bg-raise hover:text-ink`}><IconExternal size={18} /><span className={word}>Атлас</span></a>
          </li>
        )}
      </ul>
    </nav>
  )
}

/** Где я: раздел и, если открыт прогон, его название. На телефоне остаётся последнее звено. */
function Crumbs() {
  const { pathname } = useLocation()
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const list = crumbsOf(pathname, (id) => { const r = runs.find((x) => x.id === id); return r ? runTitle(r, pipelineById(pipelines, r.pipelineId)) : null })
  return (
    <ol aria-label="Где я" className="flex min-w-0 items-center text-[13px]">
      {list.map((c, i) => {
        const last = i === list.length - 1
        return (
          <li key={i} className={`items-center ${last ? 'flex min-w-0' : 'hidden shrink-0 md:flex'}`}>
            <span aria-hidden className="px-2.5 text-line-strong max-md:hidden">/</span>
            {last || !c.to ? <span className="truncate" aria-current={last ? 'page' : undefined}>{c.label}</span> : <Link to={c.to} className="text-mute hover:text-ink">{c.label}</Link>}
          </li>
        )
      })}
    </ol>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const [pinned, setPinned] = useState(readPinned)
  const [drawer, setDrawer] = useState(false)
  const loc = useLocation()
  useEffect(() => setDrawer(false), [loc.pathname])
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])
  const toggle = () => setPinned((p) => {
    try { localStorage.setItem('sepia.sidebar', p ? 'collapsed' : 'open') } catch { /* память браузера может быть закрыта */ }
    return !p
  })

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 flex h-12 items-center gap-2 border-b border-line bg-bg px-3">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Открыть меню" aria-expanded={drawer} className="btn btn-plain btn-icon -ml-1.5 md:hidden"><IconMenu size={18} /></button>
        <Link to="/" className="flex shrink-0 items-center gap-2.5"><Logo /><span className="text-[14px] font-medium max-md:sr-only">sepia</span></Link>
        <Crumbs />
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
          <CommandMenu pages={PAGES} />
          <GpuMenu />
        </div>
      </header>

      <div className="flex">
        {/* ≥ md. Внешний блок держит место, внутренний раскрывается поверх страницы: содержимое под мышью не прыгает. */}
        <aside className={`hidden shrink-0 md:block ${pinned ? 'w-52' : 'w-12'}`}>
          <div className={`group/side fixed bottom-0 left-0 top-12 z-20 flex flex-col border-r border-line bg-bg transition-[width] duration-150 ${pinned ? 'w-52' : 'w-12 hover:w-52 hover:shadow-[var(--shadow)] has-focus-visible:w-52 has-focus-visible:shadow-[var(--shadow)]'}`}>
            <Nav fold={!pinned} />
            <div className="border-t border-line p-1.5">
              <button type="button" onClick={toggle} aria-pressed={pinned} className={`${ITEM} w-full cursor-pointer text-mute hover:bg-raise hover:text-ink`}>
                <IconPin size={18} /><span className={pinned ? '' : 'opacity-0 transition-opacity duration-100 group-hover/side:opacity-100 group-has-focus-visible/side:opacity-100'}>{pinned ? 'Сворачивать' : 'Закрепить меню'}</span>
              </button>
            </div>
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <DemoBanner />
          <main>{children}</main>
        </div>
      </div>

      {/* < md: выдвижное меню */}
      {drawer && <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      <aside aria-label="Меню" className={`fixed inset-y-0 left-0 z-50 flex w-64 max-w-[85vw] flex-col border-r border-line bg-bg transition-transform duration-200 md:hidden ${drawer ? 'translate-x-0 shadow-xl' : '-translate-x-full'}`} inert={!drawer}>
        <div className="flex h-12 items-center gap-2.5 border-b border-line px-3"><Logo /><span className="font-medium">sepia</span>
          <button type="button" onClick={() => setDrawer(false)} aria-label="Закрыть меню" className="btn btn-plain btn-icon -mr-1.5 ml-auto"><IconClose /></button>
        </div>
        <Nav fold={false} onNavigate={() => setDrawer(false)} />
      </aside>

      <Lightbox />
    </div>
  )
}
