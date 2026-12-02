import { useEffect, useRef, useState } from 'react'
import type { RunDetail } from '@contract'
import { api } from '@/shared/api'
import { hideRunNow } from '@/entities/run/model/store'
import { starredCount } from '@/entities/run/lib/rows'
import { IconMore } from '@/shared/ui/icons'

const item = 'flex min-h-10 w-full cursor-pointer items-center rounded px-3 py-2 text-left hover:bg-raise'

/** Меню прогона «⋯»: скачать всё, скачать отмеченное, убрать из ленты (с вопросом на месте: вернуть убранное нельзя). */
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
      <button type="button" aria-label="Меню прогона" aria-expanded={open} onClick={() => setOpen((v) => !v)} className="grid size-9 cursor-pointer place-items-center rounded-md border border-line text-mute hover:bg-raise hover:text-ink"><IconMore /></button>
      {open && (
        <div role="menu" className="absolute right-0 top-full z-30 mt-1 w-64 rounded-md border border-line bg-panel p-1 shadow-lg">
          {results ? <a role="menuitem" href={api.zipUrl(run.id)} className={item} download>Скачать всё (zip)</a> : <span className={`${item} cursor-default text-mute`}>Скачать всё — результатов пока нет</span>}
          {stars > 0 ? <a role="menuitem" href={api.zipUrl(run.id, true)} className={item} download>Скачать отмеченное ({stars})</a> : <span className={`${item} cursor-default text-mute`}>Скачать отмеченное — ничего не отмечено</span>}
          {!ask ? (
            <button type="button" role="menuitem" onClick={() => setAsk(true)} className={`${item} text-st-fail`}>Убрать из ленты</button>
          ) : (
            <div className="rounded border border-st-fail/50 p-2 text-[13px]">
              <p>Убрать прогон из ленты? Файлы на диске останутся, но вернуть прогон в ленту нельзя.</p>
              <div className="mt-2 flex gap-2">
                <button type="button" onClick={async () => { try { await hideRunNow(run.id); setOpen(false); onHidden?.() } catch { setError('Не получилось убрать. Попробуй ещё раз.') } }} className="min-h-9 cursor-pointer rounded border border-st-fail px-3 text-st-fail hover:bg-st-fail/10">Убрать</button>
                <button type="button" onClick={() => setAsk(false)} className="min-h-9 cursor-pointer rounded border border-line px-3 hover:bg-raise">Нет</button>
              </div>
              {error && <p role="alert" className="mt-1 text-st-fail">{error}</p>}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
