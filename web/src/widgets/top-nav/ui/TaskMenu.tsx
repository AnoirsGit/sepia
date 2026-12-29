import { Link } from 'react-router'
import type { Task } from '@contract'
import { ABOUT, taskPath } from '@/entities/task/lib/about'
import type { Covers } from '@/entities/task/lib/covers'
import { TaskCover } from '@/entities/task/ui/TaskCover'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { modelTitle } from '@/entities/task/lib/models'

/**
 * Панель раздела: сверху картинками — что сделать, ниже списком — какой моделью. Обе дороги ведут на один и тот же
 * главный экран, просто с уже сделанным выбором.
 */
export function TaskMenu({ tasks, covers, onGo }: { tasks: Task[]; covers: Covers; onGo: () => void }) {
  // Модель «сама за себя» (у пайплайна без своих строк) повторила бы задачу — такие в списке не нужны.
  const models = tasks.flatMap((t) => (t.models.length > 1 ? t.models.map((m) => ({ task: t, m })) : []))
  return (
    <div className="flex flex-col gap-4 p-4">
      {/* Пять задач — пять столбцов: одинокая плитка во втором ряду читается как «остальное». */}
      <ul className={`grid grid-cols-2 gap-3 ${tasks.length === 5 ? 'sm:grid-cols-5' : 'sm:grid-cols-4'}`}>
        {tasks.map((t) => (
          <li key={t.id} className="min-w-0">
            <Link to={taskPath(t.id)} onClick={onGo} className="group block rounded-xl">
              <TaskCover id={t.id} cover={covers.tasks[t.id]} className="aspect-[16/9] w-full rounded-xl transition-[filter] group-hover:brightness-110" />
              <span className="mt-2 block text-[14px] font-medium">{t.label}</span>
              <span className="block text-[12px] leading-4 text-mute">{ABOUT[t.id].phrase}</span>
            </Link>
          </li>
        ))}
      </ul>
      {models.length > 0 && (
        <div className="border-t border-line pt-3">
          <h3 className="px-2 pb-1 text-[12px] text-mute">Сразу с моделью</h3>
          <ul className="grid gap-x-4 sm:grid-cols-2">
            {models.map(({ task, m }) => (
              <li key={`${task.id}:${m.id}`} className="min-w-0">
                <Link to={taskPath(task.id, { model: m.id })} onClick={onGo} className="flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 hover:bg-raise">
                  <span className="text-mute"><TaskIcon id={task.id} size={16} /></span>
                  <span className="min-w-0"><span className="block truncate text-[13px] font-medium">{modelTitle(m)}</span><span className="block truncate text-[12px] text-mute">{m.hint}</span></span>
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}
