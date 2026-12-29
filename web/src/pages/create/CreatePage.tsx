import { Composer } from '@/features/composer/ui/Composer'
import { useRuns } from '@/entities/run/model/store'
import { Feed } from '@/widgets/run-gallery/Feed'

/** Главный экран: задание слева, результаты справа. */
export function CreatePage() {
  const refresh = useRuns((s) => s.refresh)
  return (
    <div className="flex flex-col gap-6 p-4">
      <Composer onCreated={() => void refresh()} />
      <Feed />
    </div>
  )
}
