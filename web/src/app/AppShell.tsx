import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigationType } from 'react-router'
import { runTitle } from '@/entities/run/lib/summary'
import { useRuns } from '@/entities/run/model/store'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { Lightbox } from '@/features/lightbox/ui/Lightbox'
import { CommandMenu } from '@/widgets/command-menu/ui/CommandMenu'
import { GpuMenu } from '@/widgets/gpu-strip/GpuStrip'
import { PAGES } from '@/widgets/top-nav/lib/nav'
import { DrawerNav, TopNav } from '@/widgets/top-nav/ui/TopNav'
import { isDemo } from '@/shared/api'
import { IconClose, IconMenu } from '@/shared/ui/icons'
import { crumbsOf } from './crumbs'

function Logo() {
  return <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-[var(--go)] text-[15px] font-bold text-[var(--go-ink)]" aria-hidden>S</span>
}

/** Дорога назад с вложенной страницы: «Работы / Апскейл · cafe.png». На самих разделах её нет — раздел назван в меню. */
function Crumbs() {
  const { pathname } = useLocation()
  const runs = useRuns((s) => s.runs)
  const pipelines = usePipelines((s) => s.pipelines)
  const list = crumbsOf(pathname, (id) => { const r = runs.find((x) => x.id === id); return r ? runTitle(r, pipelineById(pipelines, r.pipelineId)) : null })
  if (list.length < 2) return null
  return (
    <ol aria-label="Где я" className="flex min-w-0 items-center px-4 pt-4 text-[13px] max-md:hidden md:px-8">
      {list.map((c, i) => {
        const last = i === list.length - 1
        return (
          <li key={i} className={`flex items-center ${last ? 'min-w-0' : 'shrink-0'}`}>
            {i > 0 && <span aria-hidden className="px-2 text-mute">/</span>}
            {last || !c.to ? <span className="truncate" aria-current={last ? 'page' : undefined}>{c.label}</span> : <Link to={c.to} className="text-mute hover:text-ink">{c.label}</Link>}
          </li>
        )
      })}
    </ol>
  )
}

/**
 * Перешли по ссылке — смотрим новую страницу сверху. «Назад» место возвращает сам браузер, его не трогаем; `replace` —
 * это правка адреса той же страницы. На главном экране с компьютера лента остаётся где была: панель задания и так видна.
 */
function useScrollTop() {
  const loc = useLocation()
  const type = useNavigationType()
  const was = useRef(loc.pathname)
  useLayoutEffect(() => {
    const same = was.current === loc.pathname
    was.current = loc.pathname
    if (type !== 'PUSH' || loc.hash) return
    if (same && loc.pathname === '/' && window.matchMedia('(min-width: 1024px)').matches) return
    window.scrollTo(0, 0)
  }, [loc, type])
}

export function AppShell({ children }: { children: ReactNode }) {
  const [drawer, setDrawer] = useState(false)
  const loc = useLocation()
  useScrollTop()
  useEffect(() => setDrawer(false), [loc.pathname, loc.search])
  useEffect(() => {
    if (!drawer) return
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [drawer])

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-30 flex h-13 items-center gap-2 border-b border-line bg-bg px-3">
        <button type="button" onClick={() => setDrawer(true)} aria-label="Открыть меню" aria-expanded={drawer} className="btn btn-plain btn-icon -ml-1.5 md:hidden"><IconMenu size={18} /></button>
        <Link to="/" aria-label="sepia: главный экран" className="mr-1 flex shrink-0 items-center gap-2.5"><Logo /><span className="text-[15px] font-semibold max-md:hidden max-lg:hidden">sepia</span></Link>
        <TopNav />
        <div className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
          {isDemo && <span className="badge text-mute max-sm:hidden" title="Всё на подделке: настоящий сервер не зовётся, карта не занята">демо</span>}
          <CommandMenu pages={PAGES} />
          <GpuMenu />
        </div>
      </header>
      <Crumbs />
      <main>{children}</main>

      {/* < md: выдвижное меню */}
      {drawer && <div className="fixed inset-0 z-40 bg-black/60 md:hidden" onClick={() => setDrawer(false)} aria-hidden />}
      <aside aria-label="Меню" className={`fixed inset-y-0 left-0 z-50 flex w-72 max-w-[85vw] flex-col border-r border-line bg-panel transition-transform duration-200 md:hidden ${drawer ? 'translate-x-0 shadow-xl' : '-translate-x-full'}`} inert={!drawer}>
        <div className="flex h-13 items-center gap-2.5 border-b border-line px-3"><Logo /><span className="font-semibold">sepia</span>
          <button type="button" onClick={() => setDrawer(false)} aria-label="Закрыть меню" className="btn btn-plain btn-icon -mr-1.5 ml-auto"><IconClose /></button>
        </div>
        <DrawerNav onGo={() => setDrawer(false)} />
      </aside>

      <Lightbox />
    </div>
  )
}
