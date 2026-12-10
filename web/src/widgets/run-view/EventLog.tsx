import type { RunEvent } from '@contract'
import { eventText } from '@/entities/run/lib/status'
import { formatClock } from '@/shared/lib/format'

// События, ради которых курс, и сбои: их красим, остальное серое. Слово остаётся, цвет — подсказка.
const EMPHASIS: Partial<Record<RunEvent['type'], string>> = {
  'run.reclaimed': 'text-st-cancelling',
  'step.unknown': 'text-st-unknown',
  'step.reconciled': 'text-st-ok',
  'step.failed': 'text-st-fail',
  'step.retrying': 'text-st-cancelling', // повтор — ещё не провал: цвет «в пути», как у подобранного прогона
  'run.failed': 'text-st-fail',
}

export function EventLog({ events }: { events: RunEvent[] }) {
  // Прогресс шага — шум: сотни строк «шаг 3: 40%». Список показывает смысл, прогресс идёт в таблицу.
  const list = events.filter((e) => e.type !== 'step.progress').slice().reverse()
  return (
    <ol className="max-h-[28rem] overflow-y-auto rounded-md border border-line bg-panel" aria-label="События прогона" aria-live="polite">
      {list.map((e) => (
        <li key={e.id} className="flex gap-3 border-b border-line px-3 py-1.5 last:border-0">
          <span className="num shrink-0 text-mute">{formatClock(e.createdAt, true)}</span>
          <span className={EMPHASIS[e.type] ?? 'text-ink'}>{eventText(e.type, e.payload)}</span>
        </li>
      ))}
      {list.length === 0 && <li className="px-3 py-2 text-mute">Событий пока нет.</li>}
    </ol>
  )
}
