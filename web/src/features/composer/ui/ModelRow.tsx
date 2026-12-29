import { useState } from 'react'
import type { Task } from '@contract'
import { modelFile, modelTitle } from '@/entities/task/lib/models'
import { clickModel, togglesOf, type TaskPick } from '@/features/task-pick/model/pick'
import { countWord } from '@/shared/lib/format'
import { IconCheck, IconChevronRight, IconModel } from '@/shared/ui/icons'
import { SideWindow } from '@/shared/ui/SideWindow'

/** Строка «Модель» и окно за ней: имя, для чего годится, галочка у выбранной. Моделей одна — выбирать нечего, строки нет. */
export function ModelRow({ task, pick, compare, onPick, onCompare }: { task: Task; pick: TaskPick; compare: boolean; onPick: (p: TaskPick) => void; onCompare: (on: boolean) => void }) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState('')
  const chosen = task.models.filter((m) => pick.models.includes(m.id))
  const toggles = togglesOf(task, pick)
  const found = task.models.filter((m) => `${modelTitle(m)} ${m.hint} ${m.label}`.toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <>
      {task.models.length > 1 && (
        <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => { setQ(''); setOpen(true) }} className="row">
          <span className="text-mute"><IconModel size={18} /></span>
          <span className="min-w-0 flex-1">
            <span className="block text-[12px] leading-4 text-mute">Модель</span>
            <span className="block truncate text-[14px] font-medium">{chosen.length > 1 ? `${countWord(chosen.length, 'модель', 'модели', 'моделей')} — сравнить` : chosen[0] && modelTitle(chosen[0])}</span>
            <span className="block truncate text-[12px] leading-4 text-mute">{chosen.length > 1 ? chosen.map(modelTitle).join(' · ') : chosen[0]?.hint}</span>
          </span>
          <span className="text-mute"><IconChevronRight size={14} /></span>
        </button>
      )}
      {toggles.map((g) => (
        <label key={g.id} className="row !items-start">
          <input type="checkbox" checked={pick.toggles.includes(g.id)} className="mt-0.5 size-4 shrink-0"
            onChange={(e) => onPick({ ...pick, toggles: e.target.checked ? [...pick.toggles.filter((x) => x !== g.id), g.id] : pick.toggles.filter((x) => x !== g.id) })} />
          <span className="min-w-0 text-[13px]">
            {g.label}
            {(g.hint || g.only) && <span className="block text-[12px] leading-4 text-mute">{[g.hint, g.only ? `только у ${g.only.join(', ')}` : null].filter(Boolean).join(' · ')}</span>}
          </span>
        </label>
      ))}
      {open && (
        <SideWindow title="Модель" onClose={() => setOpen(false)}
          aside={
            <label className="flex min-h-8 cursor-pointer items-center gap-2 text-[13px] text-mute hover:text-ink">
              <input type="checkbox" checked={compare} onChange={(e) => onCompare(e.target.checked)} className="size-4" />сравнить
            </label>
          }
          footer={compare ? <><span className="flex-1 text-[13px] text-mute">{chosen.length < 2 ? 'Отметь две или больше' : `Каждый файл — ${countWord(chosen.length, 'моделью', 'моделями', 'моделями')}`}</span><button type="button" onClick={() => setOpen(false)} className="btn">Готово</button></> : undefined}>
          {task.models.length > 8 && <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Найти модель" aria-label="Найти модель" className="field mb-2" />}
          <ul className="flex flex-col gap-0.5">
            {found.map((m) => {
              const sel = pick.models.includes(m.id)
              return (
                <li key={m.id}>
                  <button type="button" aria-pressed={sel} onClick={() => { onPick(clickModel(pick, m.id, compare)); if (!compare) setOpen(false) }}
                    className={`row !min-h-13 !bg-transparent hover:!bg-raise ${sel ? '!bg-raise' : ''}`}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] font-medium">{modelTitle(m)}{modelFile(m) && <span className="ml-2 text-[12px] font-normal text-mute">{modelFile(m)}</span>}</span>
                      <span className="block text-[12px] leading-4 text-mute">{m.hint}</span>
                    </span>
                    <span className={`grid size-5 shrink-0 place-items-center rounded-full ${sel ? 'bg-accent text-accent-ink' : compare ? 'border border-line-strong' : ''}`}>{sel && <IconCheck size={12} />}</span>
                  </button>
                </li>
              )
            })}
            {!found.length && <li className="px-3 py-4 text-[13px] text-mute">Такой модели нет.</li>}
          </ul>
        </SideWindow>
      )}
    </>
  )
}
