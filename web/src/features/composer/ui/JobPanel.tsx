import { Link } from 'react-router'
import { MODEL_PARAM } from '@tasks'
import { ABOUT } from '@/entities/task/lib/about'
import type { Covers } from '@/entities/task/lib/covers'
import { mainFields } from '../model/job'
import { rememberSave } from '@/features/new-run/model/request'
import { ParamFieldList } from '@/features/new-run/ui/ParamFieldList'
import { SaveBlock } from '@/features/new-run/ui/SaveBlock'
import { formatDuration } from '@/shared/lib/format'
import { IconCheck, IconChevronLeft, IconSliders } from '@/shared/ui/icons'
import type { Job } from '../model/useJob'
import { FileSlot } from './FileSlot'
import { ModelRow } from './ModelRow'
import { StyleRow } from './StyleRow'
import { TaskList } from './TaskList'

/**
 * Панель задания: сверху вниз — что делаем, из чего, чем, каким стилем; внизу прибита кнопка с ценой. Всё, у чего есть
 * разумное значение, спрятано в «Настройки»: чтобы запустить, их открывать не нужно.
 */
export function JobPanel({ job, covers, ahead }: { job: Job; covers: Covers; /** сколько заданий уже стоит впереди */ ahead: number }) {
  const { task, pick, pipeline, draft, media, go } = job
  const notes = [job.note, job.fitNote].filter(Boolean)
  const errors = [...new Set([job.error, job.tasksError, job.blocked, job.quoteError].filter(Boolean))]
  const messages = (notes.length > 0 || errors.length > 0) && (
    <div className="flex flex-col gap-1.5 text-[12px] leading-4">
      {errors.map((e) => <p key={e} role="alert" className="rounded-lg bg-st-fail/10 px-3 py-2 text-st-fail">{e}</p>)}
      {notes.map((n) => <p key={n} role="status" className="rounded-lg bg-[var(--field)] px-3 py-2 text-mute">{n}</p>)}
    </div>
  )

  if (!task || !pick) {
    return <div className="min-h-0 flex-1 overflow-y-auto">{messages && <div className="px-3 pt-3">{messages}</div>}<TaskList job={job} covers={covers} /></div>
  }

  const main = pipeline ? mainFields(pipeline) : []
  const runs = job.runs.length, file = job.used[0]
  const inMain = (name: string) => main.some((x) => x.name === name)
  return (
    <>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex flex-col gap-2 p-3">
          <header className="px-1 pb-1">
            <button type="button" onClick={() => job.goTask(null)} className="-ml-1.5 flex min-h-8 cursor-pointer items-center gap-1 text-[13px] text-mute hover:text-ink"><IconChevronLeft size={14} />Все задачи</button>
            <h1 className="text-[18px] font-medium leading-6">{task.label}</h1>
            <p className="text-[13px] leading-5 text-mute">{ABOUT[task.id].phrase}</p>
          </header>
          {media && <FileSlot job={job} title={media.type === 'video' ? 'Добавь видео' : 'Добавь картинку'} />}
          {messages}
          <ModelRow task={task} pick={pick} compare={job.compare} onPick={job.choose} onCompare={job.setCompare} />
          {!pipeline && <p className="px-1 text-[13px] text-mute">Загружаю настройки…</p>}
          {pipeline && draft && (
            <>
              <StyleRow pipeline={pipeline} draft={draft} setDraft={job.setDraft} covers={covers} />
              {main.length > 0 && <div className="form rounded-xl bg-[var(--field)]"><ParamFieldList bare pipeline={pipeline} draft={draft} setDraft={job.setDraft} skip={(p) => !inMain(p.name)} /></div>}
              <details open={job.fine} onToggle={(e) => { if (e.currentTarget.open !== job.fine) job.setFine(e.currentTarget.open) }} className="group rounded-xl bg-[var(--field)]">
                <summary className="row list-none [&::-webkit-details-marker]:hidden">
                  <span className="text-mute"><IconSliders size={18} /></span>
                  <span className="min-w-0 flex-1"><span className="block text-[14px] font-medium">Настройки</span><span className="block truncate text-[12px] leading-4 text-mute">{draft.save.dir.trim() ? `Сохранится в «${draft.save.dir.trim()}»` : 'Можно не трогать: всё уже стоит'}</span></span>
                  <span className="-rotate-90 text-mute transition-transform group-open:rotate-90"><IconChevronLeft size={14} /></span>
                </summary>
                {job.fine && (
                  <div className="flex flex-col gap-3 border-t border-line p-2">
                    {/* Файлы, модель, стиль и обязательные поля стоят выше — здесь их нет, чтобы выбор был в одном месте. */}
                    <div className="card form empty:hidden">
                      <ParamFieldList pipeline={pipeline} draft={draft} setDraft={job.setDraft}
                        skip={(p) => p.type === 'image' || p.type === 'video' || inMain(p.name) || (p.name === 'prompt' && !!pipeline.presets?.length) || (p.name === MODEL_PARAM && (job.target?.params[MODEL_PARAM] !== undefined || job.compare))} />
                    </div>
                    <SaveBlock onBad={job.setBadSave} save={draft.save} compare={!!draft.vary || job.runs.length > 1} req={job.runs[0]?.req ?? null} onChange={(save) => { rememberSave(pipeline.id, save); job.setDraft((d) => ({ ...d, save })) }} />
                    <Link to={`/new?${new URLSearchParams({ pipeline: pipeline.id, model: pick.models[0]! })}`} className="quiet px-1 pb-1">Все поля на одной странице</Link>
                  </div>
                )}
              </details>
            </>
          )}
        </div>
      </div>
      <footer className="border-t border-line bg-panel p-3 max-lg:sticky max-lg:bottom-0 max-lg:z-10" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>
        {job.over.length > 0 && !job.placed && (
          <p role="status" className="pb-2 text-[12px] leading-4 text-st-cancelling">
            Дороже лимита: {job.over.map((o) => `${job.over.length > 1 ? `${o.name} — ` : ''}~${formatDuration(o.seconds)} при лимите ${formatDuration(o.budget)}`).join('; ')}. Нажмёшь — значит, согласен на эту цену.
          </p>
        )}
        {job.runs.length > 0 && job.skipped.length > 0 && <p className="pb-2 text-[12px] leading-4 text-mute">Не пойдут: {job.skipped.join('; ')}.</p>}
        {job.placed && job.asking.length > 0 && (
          <p role="status" className="pb-2 text-[13px] leading-5 text-st-approval">
            Цена выросла — задание ждёт твоего согласия. <Link to={job.asking.length === 1 ? `/runs/${job.asking[0]}` : '/map'} className="underline underline-offset-4">Посмотреть и разрешить</Link>
          </p>
        )}
        {job.placed && job.asking.length === 0 && <p role="status" className="flex items-start gap-2 pb-2 text-[13px] leading-5"><span className="mt-0.5 grid size-4 shrink-0 place-items-center rounded-full bg-st-ok text-panel"><IconCheck size={10} /></span><span>Задание в очереди: результат появится <span className="max-lg:hidden">справа</span><span className="lg:hidden">ниже</span>{runs > 1 && file && <>. Моделей несколько, поэтому блоков будет {runs}: рядом их покажет <Link to={`/compare/file/${encodeURIComponent(file.name)}`} className="underline underline-offset-4">сравнение</Link></>}</span></p>}
        <button type="button" disabled={!go.enabled} onClick={() => void job.launch()} className="btn-go">
          <span>{go.label}</span>
          {go.price && <span className="num font-normal opacity-75">{go.price}</span>}
        </button>
        <p className="num min-h-4 pt-1.5 text-center text-[12px] leading-4 text-mute" aria-live="polite">
          {[job.formula, job.formula && ahead > 0 ? `впереди в очереди: ${ahead}` : null].filter(Boolean).join(' · ')}
        </p>
      </footer>
    </>
  )
}
