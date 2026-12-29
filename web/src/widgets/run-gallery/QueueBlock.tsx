import type { Pipeline, Run } from '@contract'
import type { Queue } from '@/entities/executor/model/useQueue'
import { CauseLine } from '@/entities/executor/ui/CauseLine'
import { AskingRow, CALM_STOP, NextRow } from '@/entities/executor/ui/QueueRows'
import { StopButton } from '@/features/stop-run/ui/StopButton'

export const FEED_TITLE = 'mb-2.5 px-1 text-[13px] text-mute'

interface Props { queue: Queue; pipelineOf: (r: Run) => Pipeline | undefined }

/** Дороже лимита: без ответа человека не сдвинутся, поэтому в ленте они первые — и отдельно, потому что в очереди их ещё нет. */
export function AskingBlock({ queue, pipelineOf }: Props) {
  if (!queue.asking.length) return null
  return (
    <section>
      <h2 className={FEED_TITLE}>Ждут твоего ответа</h2>
      <ul className="card rows overflow-hidden">{queue.asking.map((r) => <AskingRow key={r.id} run={r} pipeline={pipelineOf(r)} />)}</ul>
    </section>
  )
}

/** Очередь в том порядке, в каком пойдёт. Почему она стоит — один раз над списком. */
export function QueueBlock({ queue: { next, atLeast, now, cause }, pipelineOf, onChanged }: Props & { onChanged: () => void }) {
  if (!next.length) return null
  return (
    <section>
      <h2 className={FEED_TITLE}>В очереди</h2>
      <div className="card overflow-hidden">
        {cause && <CauseLine cause={cause} />}
        <ol className="rows">
          {next.map((n) => (
            <NextRow key={n.run.id} item={n} pipeline={pipelineOf(n.run)} atLeast={atLeast} now={now} action={<StopButton run={n.run} onDone={onChanged} className={CALM_STOP} />} />
          ))}
        </ol>
      </div>
    </section>
  )
}
