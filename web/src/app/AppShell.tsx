import { useEffect, useState, type ReactNode } from 'react'
import { NavLink, useLocation } from 'react-router'
import { Lightbox } from '@/features/lightbox/ui/Lightbox'
import { GpuBadge, GpuLine } from '@/widgets/gpu-strip/GpuStrip'
import { DemoBanner } from '@/widgets/demo-banner/DemoBanner'
import { IconChevronsLeft, IconChevronsRight, IconClose, IconCompare, IconExternal, IconFilm, IconJournal, IconMap, IconMenu, IconPipeline, IconQueue } from '@/shared/ui/icons'

const NAV = [
  { to: '/', label: 'Лента', end: true, icon: <IconQueue /> },
  { to: '/map', label: 'Карта', icon: <IconMap /> },
  { to: '/compare', label: 'Сравнение', icon: <IconCompare /> },
  { to: '/journal', label: 'Журнал', icon: <IconJournal /> },
  { to: '/videos', label: 'Ролики', icon: <IconFilm /> },
  { to: '/actions', label: 'Все действия', icon: <IconPipeline /> },
]

// Ссылка на атлас — только если адрес задан в окружении: хоста в коде нет.
const ATLAS_URL = import.meta.env.VITE_ATLAS_URL

function readCollapsed(): boolean {
  try { return localStorage.getItem('sepia.sidebar') === 'collapsed' } catch { return false }
}

function Logo() {
  return <span className="grid size-8 shrink-0 place-items-center rounded-md bg-accent text-base font-bold text-accent-ink" aria-hidden>S</span>
}

/** Боковая панель как у атласа: свёрнутая или широкая, внизу — карта. */
function Sidebar({ collapsed, onToggle, onNavigate, drawer }: { collapsed: boolean; onToggle?: () => void; onNavigate?: () => void; drawer?: boolean }) {
  const narrow = collapsed && !drawer
  return (
    <div className="flex h-full flex-col bg-panel">
      <div className={`flex h-14 items-center gap-2 border-b border-line ${narrow ? 'justify-center px-2' : 'px-3'}`}>
        <Logo />
        {!narrow && <span className="text-[15px] font-semibold tracking-wide">sepia</span>}
      </div>
      <nav aria-label="Разделы" className="flex-1 overflow-y-auto p-2">
        <ul className="flex flex-col gap-0.5">
          {NAV.map((n) => (
            <li key={n.to}>
              <NavLink
                to={n.to} end={n.end} onClick={onNavigate} title={narrow ? n.label : undefined}
                className={({ isActive }) =>
                  `flex min-h-10 items-center gap-3 rounded-md px-2.5 py-2 ${narrow ? 'justify-center' : ''} ${
                    isActive ? 'bg-accent-soft font-medium text-accent' : 'text-mute hover:bg-raise hover:text-ink'
                  }`}
              >
                {n.icon}
                {!narrow && <span>{n.label}</span>}
                {narrow && <span className="sr-only">{n.label}</span>}
              </NavLink>
            </li>
          ))}
          {ATLAS_URL && (
            <li>
              <a href={ATLAS_URL} target="_blank" rel="noreferrer" title={narrow ? 'Атлас' : undefined}
                className={`mt-2 flex min-h-10 items-center gap-3 rounded-md px-2.5 py-2 text-mute hover:bg-raise hover:text-ink ${narrow ? 'justify-center' : ''}`}>
                <IconExternal />
                {!narrow ? <span>Атлас</span> : <span className="sr-only">Атлас</span>}
              </a>
            </li>
          )}
        </ul>
      </nav>
      <div className="border-t border-line">
        <GpuLine compact={narrow} />
        {onToggle && !drawer && (
          <button type="button" onClick={onToggle} aria-label={collapsed ? 'Развернуть панель' : 'Свернуть панель'}
            className={`flex min-h-10 w-full cursor-pointer items-center gap-3 border-t border-line px-4 py-2 text-mute hover:bg-raise hover:text-ink ${narrow ? 'justify-center' : ''}`}>
            {collapsed ? <IconChevronsRight /> : <><IconChevronsLeft /><span>Свернуть</span></>}
          </button>
        )}
      </div>
    </div>
  )
}

export function AppShell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(readCollapsed)
  const [drawer, setDrawer] = useState(false)
  const loc = useLocation()
  useEffect(() => setDrawer(false), [loc.pathname])
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])
  const toggle = () => setCollapsed((c) => {
    try { localStorage.setItem('sepia.sidebar', c ? 'open' : 'collapsed') } catch { /* память браузера может быть закрыта */ }
    return !c
  })

  return (
    <div className="flex min-h-screen">
      {/* ≥ md: постоянная панель, прилипает к левому краю */}
      {/* Обёртка тянется на всю высоту страницы (фон и граница не обрываются), сама панель прилипает к верху окна. */}
      <aside className={`hidden shrink-0 self-stretch border-r border-line bg-panel md:block ${collapsed ? 'w-16' : 'w-60'} transition-[width] duration-150`}>
        <div className="sticky top-0 h-screen"><Sidebar collapsed={collapsed} onToggle={toggle} /></div>
      </aside>

      {/* < md: верхняя полоса и выдвижная панель */}
      <header className="fixed inset-x-0 top-0 z-30 flex h-12 items-center gap-3 border-b border-line bg-panel px-3 md:hidden">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Открыть меню" aria-expanded={drawer} className="grid size-9 cursor-pointer place-items-center rounded-md hover:bg-raise"><IconMenu /></button>
        <Logo /><span className="font-semibold tracking-wide">sepia</span>
        <span className="ml-auto min-w-0"><GpuBadge /></span>
      </header>
      {drawer && <div className="fixed inset-0 z-40 bg-black/50 md:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      <aside aria-label="Меню" className={`fixed inset-y-0 left-0 z-50 w-64 max-w-[85vw] border-r border-line shadow-xl transition-transform duration-200 md:hidden ${drawer ? 'translate-x-0' : '-translate-x-full'}`} inert={!drawer}>
        <button type="button" onClick={() => setDrawer(false)} aria-label="Закрыть меню" className="absolute right-2 top-2.5 z-10 grid size-9 cursor-pointer place-items-center rounded-md text-mute hover:bg-raise"><IconClose /></button>
        <Sidebar collapsed={false} drawer onNavigate={() => setDrawer(false)} />
      </aside>

      <Lightbox />
      <div className="min-w-0 flex-1 pt-12 md:pt-0">
        <DemoBanner />
        <main className="mx-auto max-w-[1800px] px-4 py-5 md:px-8 md:py-8">{children}</main>
      </div>
    </div>
  )
}
