import type { ReactNode } from 'react'
import { Link } from 'react-router'
import type { ComfyJob, Pipeline, Run } from '@contract'
import { runTitle } from '@/entities/run/lib/summary'
import { formatClock, formatDuration } from '@/shared/lib/format'
import { ownReason, startText, type ActiveRun, type NextRun } from '../lib/queue'
import { RunThumb } from './RunThumb'

// Строки очереди — одни на главном экране и на «Видеокарте». Кнопку остановки даёт страница (`action`): действия лежат слоем
// выше, и отсюда их не позвать.

/** Красная кнопка в каждой строке кричала бы громче самой очереди: у ждущих «Отменить» спокойная. */
export const CALM_STOP = '!border-line !bg-transparent !text-mute hover:!text-st-fail'

const ROW = 'flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3'
const TITLE = 'block truncate text-[14px] font-medium underline-offset-4 hover:underline'

/** Идёт сейчас: сколько готово, сколько осталось, «Стоп». */
export function ActiveRow({ item: { run, percent, done, left }, pipeline, action }: { item: ActiveRun; pipeline: Pipeline | undefined; action: ReactNode }) {
  const step = run.steps > 1 ? `готово ${run.doneSteps} из ${run.steps}${percent != null ? `, сейчас ${run.doneSteps + 1}-й: ${percent}%` : ''}` : percent != null ? `${percent}%` : 'считается'
  const rest = left == null || run.status !== 'running' ? null : left > 0 ? `ещё ~${formatDuration(left)}` : 'вот-вот готово'
  return (
    <li className="px-4 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-3">
        <RunThumb run={run} pipeline={pipeline} />
        <div className="min-w-0 flex-1 basis-40">
          <Link to={`/runs/${run.id}`} className={TITLE}>{runTitle(run, pipeline)}</Link>
          <p className="num mt-0.5 text-[13px] text-mute">{run.status === 'cancelling' ? 'останавливается…' : step}{rest && <span className="text-ink sm:hidden"> · {rest}</span>}</p>
        </div>
        {rest && <p className="num shrink-0 text-[14px] max-sm:hidden">{rest}</p>}
        {action}
      </div>
      <div role="progressbar" aria-label="Ход задания" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done} className="bar mt-3"><div style={{ width: `${done}%` }} /></div>
    </li>
  )
}

/** Ждёт в очереди: какой по счёту, когда начнётся, сколько займёт. Общая причина ожидания — над списком (`CauseLine`). */
export function NextRow({ item: { run, place, takes, startAt }, pipeline, atLeast, now, action }: { item: NextRun; pipeline: Pipeline | undefined; atLeast: boolean; now: number; action: ReactNode }) {
  const why = ownReason(run)
  // «Не раньше 20:47» в 20:47 ничего не говорит: когда, решает причина над списком, а это задание пойдёт первым.
  const start = startAt === null ? null : atLeast && startAt <= now ? 'начнётся первым' : startText(startAt, atLeast, now)
  return (
    <li className={ROW}>
      <span className="num w-4 shrink-0 text-right text-[13px] text-mute" aria-label={`Место ${place}`}>{place}</span>
      <RunThumb run={run} pipeline={pipeline} />
      <div className="min-w-0 flex-1 basis-40">
        <Link to={`/runs/${run.id}`} className={TITLE}>{runTitle(run, pipeline)}</Link>
        <p className="num mt-0.5 text-[13px] text-mute">
          {start && <span className="text-ink sm:hidden">{start} · </span>}
          {takes != null && takes > 0 ? `займёт ~${formatDuration(takes)}` : 'сколько займёт, неизвестно'}
          {why && ` · ${why}`}
        </p>
      </div>
      <div className="ml-auto flex items-center gap-3">
        {start && <span className="num text-[14px] max-sm:hidden">{start}</span>}
        {action}
      </div>
    </li>
  )
}

/** Дороже лимита: в очередь не встал, ждёт ответа человека. */
export function AskingRow({ run, pipeline }: { run: Run; pipeline: Pipeline | undefined }) {
  return (
    <li className={ROW}>
      <RunThumb run={run} pipeline={pipeline} />
      <div className="min-w-0 flex-1 basis-40">
        <Link to={`/runs/${run.id}`} className={TITLE}>{runTitle(run, pipeline)}</Link>
        <p className="mt-0.5 text-[13px] text-mute">Дороже лимита. Встанет в очередь, когда разрешишь.</p>
      </div>
      <Link to={`/runs/${run.id}`} className="btn ml-auto">Посмотреть цену</Link>
    </li>
  )
}

/** Свой прогон, убранный из «Работ», ещё считается: в списках его нет, но карту он занимает, и открыть его можно. */
export function UnlistedRow({ job }: { job: ComfyJob }) {
  return (
    <li className={ROW}>
      <span className="min-w-0 flex-1 basis-60">
        <span className="block text-[14px] font-medium">Задание, убранное из «Работ»</span>
        <span className="num mt-0.5 block text-[13px] text-mute">{job.progress ? `${job.progress.percent}%` : 'ещё считается'}</span>
      </span>
      {job.runId && <Link to={`/runs/${job.runId}`} className="btn ml-auto">Открыть</Link>}
    </li>
  )
}

/** Чужая задача ComfyUI — серая и без кнопок (правило 8 контракта: чужое не трогаем). */
export function ForeignRow({ job }: { job: ComfyJob }) {
  return (
    <li className={`${ROW} text-[13px] text-mute`}>
      <span className="min-w-0 flex-1 basis-60">
        {job.status === 'running' ? 'Идёт чужая задача ComfyUI' : 'Чужая задача ComfyUI: займёт карту, как только та освободится'}
        <span className="block text-[12px]">Запущена не из sepia, поэтому ни хода, ни срока не видно и остановить её отсюда нельзя.</span>
      </span>
      {job.createdAt && <span className="num text-[12px]">с {formatClock(job.createdAt)}</span>}
    </li>
  )
}
