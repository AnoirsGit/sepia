import { Link } from 'react-router'
import { QueueBoard } from '@/widgets/queue-board/QueueBoard'

export function QueuePage() {
  return (
    <>
      <div className="mb-4 flex items-center justify-between gap-3">
        <h1 className="text-lg font-semibold">Очередь</h1>
        <Link to="/new" className="inline-flex min-h-9 items-center rounded bg-accent px-3 py-1.5 font-medium text-accent-ink hover:brightness-110">
          Новый прогон
        </Link>
      </div>
      <QueueBoard />
    </>
  )
}
