import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useLocation, useSearchParams } from 'react-router'
import { sectionOf, sectionsOf, type SectionId } from '@/entities/task/lib/about'
import { useCovers } from '@/entities/task/model/covers'
import { useTasks } from '@/entities/task/model/store'
import { usePipelines } from '@/entities/pipeline/model/store'
import { IconChevronDown, IconExternal } from '@/shared/ui/icons'
import { inMore, inWorks, LINKS, MORE } from '../lib/nav'
import { TaskMenu } from './TaskMenu'

// Ссылка на атлас — только если адрес задан в окружении: хоста в коде нет.
const ATLAS_URL = import.meta.env.VITE_ATLAS_URL

type Open = { id: string; by: 'hover' | 'click' } | null
const ITEM = 'flex h-9 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2.5 text-[14px] font-medium transition-colors hover:text-ink'

/** Разделы и задачи для меню — одни и те же на компьютере и в выдвижном меню телефона. */
function useSections() {
  const { tasks, load } = useTasks()
  const pipelines = usePipelines((s) => s.pipelines)
  useEffect(() => { void load() }, [load])
  return { tasks, pipelines, sections: sectionsOf(tasks, pipelines) }
}

/** Какой раздел подсвечен: на главном экране — раздел выбранной задачи. */
function useActiveSection(): SectionId | null {
  const { pathname } = useLocation()
  const [params] = useSearchParams()
  const { tasks, pipelines } = useSections()
  const task = pathname === '/' ? tasks.find((t) => t.id === params.get('task')) : undefined
  return task ? sectionOf(task, pipelines) : null
}

/**
 * Верхнее меню словами: «Фото», «Видео» — что можно сделать, дальше свои работы и карта. Панель раздела открывается под
 * мышью, а с пальца и с клавиатуры — нажатием; Esc и нажатие мимо закрывают.
 */
export function TopNav() {
  const { sections } = useSections()
  const active = useActiveSection()
  const { pathname, search } = useLocation()
  const [open, setOpen] = useState<Open>(null)
  const covers = useCovers(open !== null)
  const timer = useRef<number | undefined>(undefined)
  const box = useRef<HTMLElement>(null)

  const later = (next: Open, ms: number) => { window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setOpen(next), ms) }
  const close = () => { window.clearTimeout(timer.current); setOpen(null) }
  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(close, [pathname, search]) // перешли — панель больше не нужна
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) close() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); box.current?.querySelector<HTMLElement>(`[data-menu="${open.id}"]`)?.focus() } }
    window.addEventListener('pointerdown', out); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('pointerdown', out); window.removeEventListener('keydown', esc) }
  }, [open])

  const menu = (id: string, label: string, current: boolean, body: ReactNode, wide = true) => {
    const on = open?.id === id
    return (
      <li key={id} className={wide ? '' : 'relative'}
        // Короткая пауза: мышь, которая просто едет мимо, меню не открывает; обратный путь до панели его не закрывает.
        onPointerEnter={(e) => { if (e.pointerType === 'mouse') later({ id, by: 'hover' }, open ? 0 : 90) }}
        onPointerLeave={(e) => { if (e.pointerType === 'mouse' && open?.by !== 'click') later(null, 160) }}>
        <button type="button" data-menu={id} aria-expanded={on} aria-current={current || undefined}
          onClick={() => { window.clearTimeout(timer.current); setOpen(on && open.by === 'click' ? null : { id, by: 'click' }) }}
          className={`${ITEM} ${current || on ? 'text-ink' : 'text-mute'}`}>
          {label}<span className={`-mr-1 transition-transform ${on ? 'rotate-180' : ''}`}><IconChevronDown size={14} /></span>
        </button>
        {on && (
          // Отступ сверху — часть панели: по нему мышь доходит от слова до панели, не закрыв её.
          <div className={`absolute top-full z-40 pt-1.5 ${wide ? 'left-3 w-[min(786px,calc(100vw-1.5rem))]' : 'right-0 w-80'}`}>
            <div className="menu-in max-h-[calc(100dvh-5rem)] overflow-y-auto rounded-[var(--r-xl)] border border-line bg-panel shadow-[var(--shadow)]">{body}</div>
          </div>
        )}
      </li>
    )
  }
  const link = (l: { to: string; label: string }, current: boolean) => (
    <li key={l.to}>
      <Link to={l.to} aria-current={current ? 'page' : undefined} className={`${ITEM} ${current ? 'text-ink' : 'text-mute'}`}>{l.label}</Link>
    </li>
  )

  return (
    <>
      <nav ref={box} aria-label="Разделы" className="hidden md:block">
        <ul className="flex items-center">
          {link(LINKS.create, pathname === '/' && !active)}
          {sections.filter((s) => s.id !== 'other').map((s) => menu(s.id, s.label, active === s.id, <TaskMenu tasks={s.tasks} covers={covers} onGo={close} />))}
          {link(LINKS.works, inWorks(pathname))}
          {link(LINKS.card, pathname === LINKS.card.to)}
          {menu('more', 'Ещё', inMore(pathname) || active === 'other', <MoreMenu onGo={close} />, false)}
        </ul>
      </nav>
      {/* Страница под открытой панелью гаснет, но нажатия не ловит: закрывает их обработчик выше. */}
      <div aria-hidden className={`pointer-events-none fixed inset-0 top-13 z-20 bg-black/55 transition-opacity duration-200 max-md:hidden ${open ? 'opacity-100' : 'opacity-0'}`} />
    </>
  )
}

function MoreMenu({ onGo }: { onGo: () => void }) {
  const { sections } = useSections()
  const other = sections.find((s) => s.id === 'other')
  const row = 'flex flex-col rounded-lg px-3 py-2 hover:bg-raise'
  return (
    <ul className="p-2">
      {other?.tasks.map((t) => <li key={t.id}><Link to={`/?task=${t.id}`} onClick={onGo} className={row}><span className="text-[13px] font-medium">Другие задачи</span><span className="text-[12px] text-mute">Свои графы и программы</span></Link></li>)}
      {MORE.map((m) => <li key={m.to}><Link to={m.to} onClick={onGo} className={row}><span className="text-[13px] font-medium">{m.label}</span><span className="text-[12px] text-mute">{m.note}</span></Link></li>)}
      {ATLAS_URL && <li><a href={ATLAS_URL} target="_blank" rel="noreferrer" className={`${row} !flex-row items-center gap-2`}><span className="text-[13px] font-medium">Атлас</span><IconExternal size={14} /></a></li>}
    </ul>
  )
}

/** То же меню в выдвижной панели телефона: одним столбцом, задачи видны сразу, без наведения. */
export function DrawerNav({ onGo }: { onGo: () => void }) {
  const { sections } = useSections()
  const { pathname, search } = useLocation()
  const row = (to: string, label: string) => {
    const on = `${pathname}${search}` === to || (to !== '/' && !to.includes('?') && pathname === to)
    return <li key={to}><Link to={to} onClick={onGo} aria-current={on ? 'page' : undefined} className={`flex min-h-11 items-center rounded-lg px-3 text-[14px] ${on ? 'bg-press text-ink' : 'hover:bg-raise'}`}>{label}</Link></li>
  }
  const head = (s: string) => <h3 className="px-3 pb-1 pt-4 text-[12px] text-mute">{s}</h3>
  return (
    <nav aria-label="Разделы" className="min-h-0 flex-1 overflow-y-auto p-2">
      <ul>{Object.values(LINKS).map((l) => row(l.to, l.label))}</ul>
      {sections.map((s) => <div key={s.id}>{head(s.label)}<ul>{s.tasks.map((t) => row(`/?task=${t.id}`, t.label))}</ul></div>)}
      {head('Ещё')}
      <ul>{MORE.map((m) => row(m.to, m.label))}</ul>
    </nav>
  )
}
