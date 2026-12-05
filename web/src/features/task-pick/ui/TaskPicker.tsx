import type { Task } from '@contract'
import { clickModel, loadPick, pickTask, rememberPick, togglesOf, type TaskPick } from '../model/pick'

const big = 'min-h-11 cursor-pointer rounded-lg border px-4 py-2 text-[15px] font-medium transition'
const idle = 'border-line bg-panel text-ink hover:bg-raise'
const on = 'border-accent bg-accent-soft text-accent'

/**
 * «Что сделать × какой моделью» (шаг 6в): кнопки задач, под ними — список «Модель» (название и строка описания),
 * под ним — галочки выбранной модели. Пайплайнов человек не видит: строка сама знает, куда ведёт.
 * `onCompare` есть — над списком переключатель «сравнить модели», строки становятся галочками.
 * `cols` — сколько столбцов у списка на широком экране: в полосе три, в узкой колонке подробной формы один.
 */
export function TaskPicker({ tasks, pick, onPick, compare = false, onCompare, cols = 3 }: {
  tasks: Task[]
  pick: TaskPick | null
  onPick: (next: TaskPick | null) => void
  compare?: boolean
  onCompare?: (on: boolean) => void
  cols?: 1 | 3
}) {
  const task = tasks.find((t) => t.id === pick?.task)
  const set = (next: TaskPick | null) => { if (next) rememberPick(next); onPick(next) }
  const toggles = task && pick ? togglesOf(task, pick) : []
  const grid = cols === 3 ? 'sm:grid-cols-2 lg:grid-cols-3' : ''

  return (
    <div className="flex flex-col gap-3">
      <div role="group" aria-label="Что сделать" className="flex flex-wrap items-center gap-2">
        {tasks.map((t) => (
          <button key={t.id} type="button" aria-pressed={t.id === pick?.task} onClick={() => set(t.id === pick?.task ? null : pickTask(t, loadPick(t.id)))}
            className={`${big} ${t.id === pick?.task ? on : idle}`}>{t.label}</button>
        ))}
        {tasks.length === 0 && <span className="text-mute">Для таких файлов нет пайплайна.</span>}
      </div>

      {task && pick && (
        <div role="group" aria-label="Модель" className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center justify-between gap-x-3">
            <span className="text-[13px] text-mute">Модель{compare ? ' — отметь две или больше' : ''}</span>
            {onCompare && task.models.length > 1 && (
              <label className="flex min-h-9 cursor-pointer items-center gap-2 text-[13px] text-mute hover:text-ink">
                <input type="checkbox" checked={compare} onChange={(e) => onCompare(e.target.checked)} className="size-4 accent-[var(--accent)]" />
                сравнить модели
              </label>
            )}
          </div>
          <ul className={`m-0 grid list-none gap-1.5 p-0 ${grid}`}>
            {task.models.map((m) => {
              const sel = pick.models.includes(m.id)
              return (
                <li key={m.id} className="min-w-0">
                  <button type="button" aria-pressed={sel} title={m.hint} onClick={() => set(clickModel(pick, m.id, compare))}
                    className={`flex min-h-11 w-full cursor-pointer items-start gap-2.5 rounded-md border px-3 py-1.5 text-left transition ${sel ? 'border-accent bg-accent-soft' : 'border-line bg-panel hover:bg-raise'}`}>
                    {/* Отметка говорит, как устроен список: кружок — одна модель, квадрат — несколько для сравнения. */}
                    <span aria-hidden className={`mt-1 grid size-3.5 shrink-0 place-items-center border ${compare ? 'rounded-sm' : 'rounded-full'} ${sel ? 'border-accent bg-accent' : 'border-mute'}`}>
                      {sel && <span className={`size-1.5 bg-accent-ink ${compare ? 'rounded-[1px]' : 'rounded-full'}`} />}
                    </span>
                    <span className="min-w-0">
                      <span className={`block font-medium ${sel ? 'text-accent' : 'text-ink'}`}>{m.label}</span>
                      <span className="block text-[12px] leading-snug text-mute">{m.hint}</span>
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
          {toggles.map((g) => (
            <label key={g.id} className="flex min-h-9 cursor-pointer items-start gap-2 pt-1">
              <input type="checkbox" checked={pick.toggles.includes(g.id)} className="mt-0.5 size-4 shrink-0 accent-[var(--accent)]"
                onChange={(e) => set({ ...pick, toggles: e.target.checked ? [...pick.toggles.filter((x) => x !== g.id), g.id] : pick.toggles.filter((x) => x !== g.id) })} />
              <span className="min-w-0">
                <span className="font-medium">{g.label}</span>
                {(g.hint || g.only) && <span className="block text-[12px] text-mute">{[g.hint, g.only ? `только у ${g.only.join(', ')}` : null].filter(Boolean).join(' · ')}</span>}
              </span>
            </label>
          ))}
        </div>
      )}
    </div>
  )
}
