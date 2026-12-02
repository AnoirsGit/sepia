import { Composer } from '@/features/composer/ui/Composer'
import { useRuns } from '@/entities/run/model/store'
import { Feed } from '@/widgets/run-gallery/Feed'

/** Главный экран: полоса постановки сверху и лента прогонов — картинки сразу, без открытия. */
export function FeedPage() {
  const refresh = useRuns((s) => s.refresh)
  return (
    <div className="flex flex-col gap-6">
      <Composer onCreated={() => void refresh()} />
      <Feed />
    </div>
  )
}
