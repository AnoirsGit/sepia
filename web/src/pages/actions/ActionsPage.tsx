import { Link } from 'react-router'
import { IconPipeline, IconPlus } from '@/shared/ui/icons'

const card = 'flex items-start gap-3 rounded-lg border border-line bg-panel p-4 hover:bg-raise'

/** «Все действия»: то, что не нужно каждый день, — полная форма со всеми полями и каталог пайплайнов. */
export function ActionsPage() {
  return (
    <>
      <h1 className="mb-4 text-lg font-semibold">Все действия</h1>
      <div className="grid gap-3 sm:grid-cols-2">
        <Link to="/new" className={card}>
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><IconPlus /></span>
          <span><span className="block font-semibold">Подробная форма</span><span className="text-mute">Все поля пайплайна на одной странице: модель, подсказка, сид, размер, папка и имя файлов.</span></span>
        </Link>
        <Link to="/pipelines" className={card}>
          <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-accent-soft text-accent"><IconPipeline /></span>
          <span><span className="block font-semibold">Пайплайны</span><span className="text-mute">Каталог: что умеет каждый, какие модели нужны, всё ли на месте.</span></span>
        </Link>
      </div>
    </>
  )
}
