import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import type { Pipeline, Task } from '@contract'
import { ABOUT } from '@/entities/task/lib/about'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import type { Work } from '@/entities/run/lib/works'
import { useLightbox } from '@/features/lightbox/model/store'
import { IconClose, IconCompare, IconDownload, IconMore, IconQueue, IconStar } from '@/shared/ui/icons'
import { compareOf, nextOf, nextPath } from '../lib/chosen'

/** Файлы по одному, с паузой: пачку одновременных загрузок браузер обрезает до первой. */
async function download(works: Work[]) {
  for (const w of works) {
    const a = document.createElement('a')
    a.href = w.url
    a.download = w.path.split('/').at(-1) || w.title
    document.body.appendChild(a); a.click(); a.remove()
    await new Promise((r) => setTimeout(r, 250))
  }
}

/**
 * Плашка выбранного: снизу по центру, пока хоть что-то выбрано. Первым «дальше» стоит самое частое — увеличить, остальное
 * — под «…». Чего с этим набором нельзя, о том говорит строка под кнопками: подсказку под мышью с телефона не увидеть;
 * сами погашенные кнопки там не показываем — место дороже.
 */
export function ChosenBar({ chosen, tasks, pipelines, onStar, onClear }: { chosen: Work[]; tasks: Task[]; pipelines: Pipeline[]; onStar: (works: Work[], on: boolean) => void; onClear: () => void }) {
  const [menu, setMenu] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!menu) return
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setMenu(false) }
    window.addEventListener('pointerdown', out)
    return () => window.removeEventListener('pointerdown', out)
  }, [menu])
  useEffect(() => {
    // Первый Esc закрывает меню, следующий снимает выбор. Слушаем раньше остальных: просмотр и окна закрываются своим
    // Esc, и заодно терять из-за этого выбор нельзя.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || useLightbox.getState().isOpen || (e.target as HTMLElement).closest?.('input, [role="dialog"]')) return
      if (menu) setMenu(false)
      else onClear()
    }
    window.addEventListener('keydown', esc, true)
    return () => window.removeEventListener('keydown', esc, true)
  }, [menu, onClear])

  const next = nextOf(chosen, tasks, pipelines)
  const [first, ...rest] = typeof next === 'string' ? [] : next
  const starrable = chosen.filter((w) => w.starred !== null)
  const allStarred = starrable.length > 0 && starrable.every((w) => w.starred)
  const pair = chosen.length === 2 ? compareOf(chosen) : null
  const run = chosen.length === 1 ? chosen[0]!.runId : null
  const why = [typeof next === 'string' ? next : null, pair && 'why' in pair ? pair.why : null].filter(Boolean).join(' ')
  const b = 'btn max-sm:!px-2.5'
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-0 z-20 flex justify-center p-3 md:p-5" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>
      <div role="region" aria-label="Выбранные работы" className="pop pointer-events-auto max-w-full p-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="flex h-9 items-center gap-2 pl-1.5 pr-2 max-sm:w-[calc(100%-3.5rem)]">
            <span aria-hidden className="flex -space-x-2 max-md:hidden">
              {chosen.slice(0, 3).map((w) => w.thumb && <img key={w.id} src={w.thumb} alt="" className="size-7 rounded-md border border-panel object-cover" />)}
            </span>
            <span className="num whitespace-nowrap text-[13px] font-medium" aria-live="polite">Выбрано {chosen.length}</span>
          </span>
          <button type="button" onClick={onClear} aria-label="Снять выбор" title="Снять выбор (Esc)" className="btn btn-plain btn-icon sm:order-last"><IconClose /></button>
          <button type="button" onClick={() => void download(chosen)} className={b}><IconDownload />Скачать</button>
          {starrable.length > 0 && <button type="button" onClick={() => onStar(starrable, !allStarred)} className={b}><IconStar filled={allStarred} />{allStarred ? 'Убрать звезду' : 'Отметить'}</button>}
          {first ? <Link to={nextPath(first, chosen)} className={b}><TaskIcon id={first.id} size={16} />{ABOUT[first.id].verb}…</Link> : <button type="button" disabled className={`${b} max-sm:hidden`}>Дальше</button>}
          {pair && ('to' in pair ? <Link to={pair.to} className={b}><IconCompare />Сравнить</Link> : <button type="button" disabled className={`${b} max-sm:hidden`}><IconCompare />Сравнить</button>)}
          {(rest.length > 0 || run) && (
            <div ref={box} className="relative">
              <button type="button" aria-label="Что ещё сделать" title="Что ещё сделать" aria-expanded={menu} onClick={() => setMenu((v) => !v)} className="btn btn-icon"><IconMore /></button>
              {menu && (
                <div className="pop absolute bottom-full right-0 mb-2 w-72 max-w-[calc(100vw-2rem)] p-1">
                  {rest.map((t) => (
                    <Link key={t.id} to={nextPath(t, chosen)} className="menu-item !py-1.5">
                      <span className="text-mute"><TaskIcon id={t.id} size={18} /></span>
                      <span className="min-w-0"><span className="block">{ABOUT[t.id].verb}</span><span className="block truncate text-[12px] text-mute">{ABOUT[t.id].phrase}</span></span>
                    </Link>
                  ))}
                  {run && <Link to={`/runs/${run}`} className={`menu-item ${rest.length ? 'mt-1 border-t border-line' : ''}`}><span className="text-mute"><IconQueue size={18} /></span>Как это сделано</Link>}
                </div>
              )}
            </div>
          )}
        </div>
        {why && <p className="px-1.5 pb-0.5 pt-1.5 text-[12px] text-mute sm:max-w-md">{why}</p>}
      </div>
    </div>
  )
}
