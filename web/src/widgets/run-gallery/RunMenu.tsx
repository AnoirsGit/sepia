import { useEffect, useRef, useState } from 'react'
import type { RunDetail } from '@contract'
import { api } from '@/shared/api'
import { hideRunNow } from '@/entities/run/model/store'
import { starredCount } from '@/entities/run/lib/rows'
import { isFinished } from '@/entities/run/lib/status'
import { IconMore } from '@/shared/ui/icons'

const item = 'menu-item'

/** Меню прогона «⋯»: скачать всё, скачать отмеченное, убрать из работ (с вопросом на месте: вернуть убранное нельзя). */
export function RunMenu({ detail, onHidden }: { detail: RunDetail; onHidden?: () => void }) {
  const [open, setOpen] = useState(false)
  const [ask, setAsk] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const { run } = detail
  const stars = starredCount(detail)
  const results = detail.steps.some((s) => s.result)

  useEffect(() => {
    if (!open) return
    const out = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) { setOpen(false); setAsk(false) } }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); setAsk(false) } }
    window.addEventListener('mousedown', out); window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', out); window.removeEventListener('keydown', esc) }
  }, [open])

  return (
    <div ref={box} className="relative">
      <button type="button" aria-label="Меню прогона" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="btn btn-plain btn-icon"><IconMore /></button>
      {open && (
        <div role="menu" className="pop absolute right-0 top-full z-20 mt-1 w-72 max-w-[calc(100vw-3rem)] p-1">
          {results ? <a role="menuitem" href={api.zipUrl(run.id)} className={item} download>Скачать всё (zip)</a> : <span className={`${item} !cursor-default !bg-transparent !text-mute`}>Скачать всё — результатов пока нет</span>}
          {stars > 0 ? <a role="menuitem" href={api.zipUrl(run.id, true)} className={item} download>Скачать отмеченное ({stars})</a> : <span className={`${item} !cursor-default !bg-transparent !text-mute`}>Скачать отмеченное — ничего не отмечено</span>}
          {/* Идущий прогон не убираем: из списков он пропал бы, а карту занимал бы дальше — и остановить его было бы негде. */}
          {!isFinished(run.status) ? (
            <span className={`${item} !cursor-default !bg-transparent !text-mute`}>Убрать из работ — когда закончится</span>
          ) : !ask ? (
            <button type="button" role="menuitem" onClick={() => setAsk(true)} className={`${item} !text-st-fail`}>Убрать из работ</button>
          ) : (
            <div className="mt-1 border-t border-line p-2.5 text-[13px]">
              <p>Убрать прогон из ленты и «Работ»? Файлы на диске останутся, но вернуть его сюда нельзя.</p>
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={async () => { try { await hideRunNow(run.id); setOpen(false); onHidden?.() } catch { setError('Не получилось убрать. Попробуй ещё раз.') } }} className="btn btn-danger">Убрать</button>
                <button type="button" onClick={() => setAsk(false)} className="btn">Нет</button>
              </div>
              {error && <p role="alert" className="mt-1 text-st-fail">{error}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
