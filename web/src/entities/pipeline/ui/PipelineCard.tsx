import type { Pipeline } from '@contract'
import { needsCard } from '@tasks'
import { formatDuration } from '@/shared/lib/format'

export function PipelineCard({ p, selected, onSelect }: { p: Pipeline; selected: boolean; onSelect: () => void }) {
  return (
    <button
      type="button"
      onClick={onSelect}
      aria-pressed={selected}
      className="option !flex-col !gap-1"
    >
      <div className="text-[13px]">{p.title}</div>
      <div className="line-clamp-2 text-[12px] text-mute">{p.description}</div>
      <div className="num text-[12px] text-mute">
        ~{formatDuration(p.estSeconds)} на шаг · {needsCard(p) ? `память ${p.vramGb} ГБ` : 'без видеокарты'}
      </div>
    </button>
  )
}

/** Отметка проверки из docs/ui.md: «на месте» / «нет файла такого-то» / «не проверяли»; у команды без карты сверять нечего. */
export function checkText(p: Pipeline): { text: string; tone: 'ok' | 'fail' | 'queued' } {
  if (!needsCard(p)) return { text: 'программа на процессоре: ComfyUI не нужен', tone: 'ok' }
  if (!p.check) return { text: 'не проверяли: ComfyUI был выключен', tone: 'queued' }
  if (p.check.ok) return { text: 'ноды и модели на месте', tone: 'ok' }
  return { text: `нет файла: ${p.check.missing.map((m) => m.split('/').pop()).join(', ')}`, tone: 'fail' }
}
