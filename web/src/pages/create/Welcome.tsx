import type { Task } from '@contract'
import { ABOUT } from '@/entities/task/lib/about'
import type { Covers } from '@/entities/task/lib/covers'
import { TaskCover } from '@/entities/task/ui/TaskCover'

const STEPS: Array<[string, string]> = [
  ['Выбери, что сделать', 'Увеличить, перерисовать, поставить товар в сцену'],
  ['Добавь файлы', 'Перетащи на страницу или возьми с этого ПК'],
  ['Нажми кнопку с ценой', 'Цена — секунды работы видеокарты. Готовое появится здесь'],
]

/** Пока ничего не сделано: три шага и те же дела крупными плитками. */
export function Welcome({ tasks, covers, onTask }: { tasks: Task[]; covers: Covers; onTask: (id: string) => void }) {
  return (
    <div className="flex flex-col gap-8 py-2">
      <ol className="grid gap-3 sm:grid-cols-3">
        {STEPS.map(([title, text], i) => (
          <li key={title} className="card p-4">
            <span aria-hidden className="grid size-7 place-items-center rounded-full bg-raise text-[13px] font-medium">{i + 1}</span>
            <span className="mt-3 block text-[15px] font-medium">{title}</span>
            <span className="block text-[13px] text-mute">{text}</span>
          </li>
        ))}
      </ol>
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-4" aria-label="Что можно сделать">
        {tasks.map((t) => (
          <li key={t.id}>
            <button type="button" onClick={() => onTask(t.id)} className="tile !bg-transparent">
              <TaskCover id={t.id} cover={covers.tasks[t.id]} className="aspect-[4/3] w-full rounded-xl" />
              <span className="mt-2 block text-[14px] font-medium">{t.label}</span>
              <span className="block pb-1 text-[12px] leading-4 text-mute">{ABOUT[t.id].phrase}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  )
}
