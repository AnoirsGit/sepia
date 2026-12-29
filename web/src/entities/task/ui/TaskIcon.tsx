import type { TaskId } from '@contract'
import { IconBanner, IconBox, IconBrush, IconFace, IconFilm, IconSpark, IconUpscale, IconVideoUp } from '@/shared/ui/icons'

const ICONS: Record<TaskId, typeof IconSpark> = {
  upscale: IconUpscale, 'upscale-video': IconVideoUp, restyle: IconBrush, faces: IconFace, 'product-scene': IconBox, banner: IconBanner, film: IconFilm, other: IconSpark,
}

export function TaskIcon({ id, size = 18 }: { id: TaskId; size?: number }) {
  const I = ICONS[id] ?? IconSpark
  return <I size={size} />
}
