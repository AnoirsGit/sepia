import { Link } from 'react-router'
import { toneBg } from '@/shared/ui/StateBadge'
import type { WaitCause } from '../lib/cause'
import { useExecutor } from '../model/store'

/** Почему очередь стоит — одной строкой над списком: что случилось, что будет дальше и одна кнопка, если отсюда можно помочь. */
export function CauseLine({ cause }: { cause: WaitCause }) {
  const busy = useExecutor((s) => s.busy)
  const failed = useExecutor((s) => s.failed)
  const { release, start } = useExecutor.getState()
  return (
    <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line px-4 py-3 text-[13px]">
      <p className="min-w-0 flex-1 basis-60">
        <span aria-hidden className={`mr-2 inline-block size-1.5 rounded-full align-middle ${toneBg(cause.tone)}`} />
        <span className="num font-medium">{cause.title}.</span> <span className="text-mute">{cause.text}</span>
        {cause.id === 'failed' && <> <Link to="/map" className="text-mute underline underline-offset-4 hover:text-ink">Почему</Link></>}
      </p>
      {cause.act === 'release' && <button type="button" disabled={busy} onClick={() => void release()} className="btn">Снять паузу</button>}
      {cause.act === 'start' && <button type="button" disabled={busy} onClick={() => void start()} className="btn">Запустить ещё раз</button>}
      {cause.runId && <Link to={`/runs/${cause.runId}`} className="btn">Открыть</Link>}
      {cause.act && failed && <p role="alert" className="w-full text-st-fail">Не получилось: {failed}</p>}
    </div>
  )
}
