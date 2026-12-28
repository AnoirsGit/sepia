import type { RunEvent } from '@contract'
import { eventText } from '@/entities/run/lib/status'
import { formatClock } from '@/shared/lib/format'

// Три события — те, ради которых курс: их красим, остальное серое. Слово остаётся, цвет — подсказка.
const EMPHASIS: Partial<Record<RunEvent['type'], string>> = {
  'run.reclaimed': 'text-st-cancelling',
  'step.unknown': 'text-st-unknown',
  'step.reconciled': 'text-st-ok',
  'step.failed': 'text-st-fail',
  'run.failed': 'text-st-fail',
}

export function EventLog({ events }: { events: RunEvent[] }) {
  // Прогресс шага — шум: сотни строк «шаг 3: 40%». Список показывает смысл, прогресс идёт в таблицу.
  const list = events.filter((e) => e.type !== 'step.progress').slice().reverse()
  return (
    <ol className="card rows max-h-[28rem] overflow-y-auto text-[13px]" aria-label="События прогона" aria-live="polite">
      {list.map((e) => (
        <li key={e.id} className="flex gap-3 px-4 py-2">
          <span className="num shrink-0 text-mute">{formatClock(e.createdAt, true)}</span>
          <span className={EMPHASIS[e.type] ?? 'text-ink'}>{eventText(e.type, e.payload)}</span>
        </li>
      ))}
      {list.length === 0 && <li className="px-4 py-3 text-mute">Событий пока нет.</li>}
    </ol>
  )
}
