import { useEffect, useRef, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { TaskId } from '@contract'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { worksPath, type WorksCount, type WorksFilter } from '@/entities/run/lib/works'
import { IconGrid, IconPipeline, IconStar } from '@/shared/ui/icons'

interface Item { to: string; on: boolean; icon: ReactNode; label: string; count: string }

/**
 * Что показать: всё, отмеченное, одна задача или файлы самого ComfyUI. Каждый пункт — ссылка: «назад» возвращает
 * прежний. На компьютере — колонка слева, на телефоне — строка, которую листают пальцем.
 */
export function WorksNav({ filter, count, tasks, comfy }: { filter: WorksFilter; count: WorksCount | null; tasks: Array<{ id: TaskId; label: string }>; comfy: string }) {
  // На телефоне выбранный пункт может стоять за краем строки — подвигаем её к нему.
  const row = useRef<HTMLUListElement>(null)
  useEffect(() => { row.current?.querySelector('[aria-current]')?.scrollIntoView({ inline: 'center', block: 'nearest' }) }, [filter, count === null])
  const n = (v: number | undefined) => (count ? String(v ?? 0) : '')
  const item = (f: WorksFilter, icon: ReactNode, label: string, c: string): Item => ({ to: worksPath(f), on: f.show === filter.show && f.task === filter.task, icon, label, count: c })
  const groups: Item[][] = [
    [item({ show: 'all', task: null }, <IconGrid />, 'Всё', n(count?.all)), item({ show: 'starred', task: null }, <IconStar />, 'Отмеченные', n(count?.starred))],
    tasks.map((t) => item({ show: 'all', task: t.id }, <TaskIcon id={t.id} size={16} />, t.label, n(count?.tasks[t.id]))),
    [item({ show: 'comfy', task: null }, <IconPipeline />, 'Из ComfyUI', comfy)],
  ].filter((g) => g.length > 0)
  return (
    <nav aria-label="Какие работы показать">
      <div className="flex flex-col gap-3 max-md:hidden">
        {groups.map((g, i) => (
          <ul key={i} className="flex flex-col gap-0.5 [&+&]:border-t [&+&]:border-line [&+&]:pt-3">
            {g.map((x) => (
              <li key={x.to}>
                <Link to={x.to} aria-current={x.on ? 'page' : undefined} className={`menu-item ${x.on ? '!bg-press' : 'text-ink'}`}>
                  <span className={x.on ? 'text-accent' : 'text-mute'}>{x.icon}</span>
                  <span className="min-w-0 flex-1 truncate">{x.label}</span>
                  <span className="num text-[12px] text-mute">{x.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        ))}
      </div>
      <ul ref={row} className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-1 [scrollbar-width:none] md:hidden">
        {groups.flat().map((x) => (
          <li key={x.to} className="shrink-0"><Link to={x.to} aria-current={x.on ? 'true' : undefined} className="chip">{x.label}<span className="num text-mute">{x.count}</span></Link></li>
        ))}
      </ul>
    </nav>
  )
}
