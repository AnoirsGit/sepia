import { Link } from 'react-router'
import { IconChevronRight, IconPipeline, IconPlus } from '@/shared/ui/icons'
import { Page } from '@/shared/ui/Page'

const row = 'flex items-center gap-4 px-4 py-3.5 hover:bg-raise'

/** «Все действия»: то, что не нужно каждый день, — полная форма со всеми полями и каталог пайплайнов. */
export function ActionsPage() {
  return (
    <Page title="Все действия" note="То, что нужно не каждый день.">
      <div className="card rows overflow-hidden">
        <Link to="/new" className={row}>
          <span className="shrink-0 text-mute"><IconPlus /></span>
          <span className="min-w-0 flex-1"><span className="block">Подробная форма</span><span className="text-[13px] text-mute">Все поля пайплайна на одной странице: модель, подсказка, сид, размер, папка и имя файлов.</span></span><span className="text-mute"><IconChevronRight /></span>
        </Link>
        <Link to="/pipelines" className={row}>
          <span className="shrink-0 text-mute"><IconPipeline /></span>
          <span className="min-w-0 flex-1"><span className="block">Пайплайны</span><span className="text-[13px] text-mute">Каталог: что умеет каждый, какие модели нужны, всё ли на месте.</span></span><span className="text-mute"><IconChevronRight /></span>
        </Link>
      </div>
    </Page>
  )
}
