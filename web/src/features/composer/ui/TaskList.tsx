import type { Task } from '@contract'
import { capacity } from '@/entities/pipeline/lib/media'
import { ABOUT, sectionsOf } from '@/entities/task/lib/about'
import type { Covers } from '@/entities/task/lib/covers'
import { offerFor } from '@/entities/task/lib/offer'
import { TaskCover } from '@/entities/task/ui/TaskCover'
import { IconChevronRight } from '@/shared/ui/icons'
import type { Job } from '../model/useJob'
import { FileSlot } from './FileSlot'

/** «Что сделать»: каждое дело — картинка, имя и что получится. Файлы можно бросить и до выбора — останутся подходящие дела. */
export function TaskList({ job, covers }: { job: Job; covers: Covers }) {
  const { tasks, pipelines, files } = job
  const kind = files[0]?.kind
  const fit = kind ? offerFor(tasks, pipelines, kind, 1) : tasks
  const sections = sectionsOf(fit, pipelines)
  // «Возьмёт один» говорим заранее, а не после выбора.
  const few = (t: Task) => { const p = pipelines.find((x) => x.id === t.models[0]?.target.pipelineId); const n = p && files.length ? capacity(p) : 0; return n && n < files.length ? (n === 1 ? 'возьмёт один файл' : `возьмёт ${n} файла`) : null }
  return (
    <div className="flex flex-col gap-4 p-3">
      <h1 className="px-1 pt-1 text-[18px] font-medium">{files.length ? 'Что с ними сделать?' : 'Что сделать?'}</h1>
      {files.length > 0 && <FileSlot job={job} title="Добавь файлы" />}
      {job.loading && <div aria-label="Загружаю список" className="flex flex-col gap-1.5">{[0, 1, 2, 3].map((i) => <div key={i} className="h-15 animate-pulse rounded-xl bg-[var(--field)]" />)}</div>}
      {sections.map((s) => (
        <section key={s.id}>
          {s.tasks[0]?.label !== s.label && <h2 className="px-1 pb-1.5 text-[12px] text-mute">{s.label}</h2>}
          <ul className="flex flex-col gap-1.5">
            {s.tasks.map((t) => (
              <li key={t.id}>
                <button type="button" onClick={() => job.goTask(t.id)} className="row !p-2">
                  <TaskCover id={t.id} cover={covers.tasks[t.id]} className="h-11 w-14 shrink-0 rounded-lg" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[14px] font-medium">{t.label}</span>
                    <span className="block text-[12px] leading-4 text-mute">{few(t) ?? ABOUT[t.id].phrase}</span>
                  </span>
                  <span className="text-mute"><IconChevronRight size={14} /></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!job.loading && !job.tasksError && files.length > 0 && !fit.length && <p className="px-1 text-[13px] text-mute">С такими файлами пока ничего сделать нельзя.</p>}
      {files.length === 0 && !job.loading && <FileSlot job={job} title="Или начни с файла" />}
    </div>
  )
}
