import type { Api } from '@contract'
import { stageInfo } from '../api'

/** Мелкая метка «шаг N» у кнопки, которая оживёт позже. Берётся из stages.ts, руками не пишется. */
export function StageTag({ method }: { method: keyof Api }) {
  const { label } = stageInfo(method)
  if (!label) return null
  return (
    <span className="rounded border border-current px-1 py-px text-[10px] font-normal uppercase tracking-wide opacity-70">
      {label}
    </span>
  )
}
