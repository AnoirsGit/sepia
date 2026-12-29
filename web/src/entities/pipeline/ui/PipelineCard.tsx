import type { ReactNode } from 'react'
import type { Pipeline } from '@contract'
import { needsCard } from '@tasks'
import { formatDuration } from '@/shared/lib/format'
import { toneBg, toneText } from '@/shared/ui/StateBadge'

/** Карточка пайплайна: что делает, сколько занимает, готов ли. Всё с именами нод и файлов — под «Подробностями». */
export function PipelineCard({ p, icon, phrase, facts, models, action, children }: {
  p: Pipeline
  icon: ReactNode
  phrase: string
  facts: string
  models: Array<{ title: string; hint: string }>
  action: ReactNode
  /** Строки в подробности от страницы: где пайплайн выбрать, ссылка на все поля. */
  children?: ReactNode
}) {
  const c = checkText(p)
  return (
    <article className="card flex flex-col px-4 pb-1.5 pt-4">
      <div className="flex items-start gap-3">
        <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-lg bg-raise">{icon}</span>
        <div className="min-w-0">
          <h3 className="text-[15px] font-medium leading-5">{p.title}</h3>
          <p className="text-[13px] text-mute">{phrase}</p>
        </div>
      </div>
      <p className="mt-3 text-[13px]">{facts}</p>
      {/* Одна модель — чем хороша; несколько — просто какие: чем они отличаются, видно там, где выбирают. */}
      {models.length > 0 && (
        <p className="line-clamp-2 text-[13px] text-mute" title={models.map((m) => `${m.title} — ${m.hint}`).join('\n')}>
          {models.length === 1 ? `${models[0]!.title}: ${models[0]!.hint}` : `Модели: ${models.map((m) => m.title).join(' · ')}`}
        </p>
      )}
      <div className="mt-auto flex items-center justify-between gap-3 pt-4">
        <span className={`flex min-w-0 items-start gap-2 text-[12px] leading-4 ${c.tone === 'ok' ? 'text-mute' : toneText(c.tone)}`} title={c.help}>
          <span aria-hidden className={`mt-[5px] size-1.5 shrink-0 rounded-full ${toneBg(c.tone)}`} /><span className="min-w-0 [overflow-wrap:anywhere]">{c.text}</span>
        </span>
        {action}
      </div>
      <details className="mt-3 border-t border-line pt-1 text-[12px]">
        <summary className="fold min-h-9 text-mute hover:text-ink">Подробности</summary>
        <p className="mb-3 text-[13px]">{p.description}</p>
        <dl className="m-0 grid gap-y-0.5 [&_dd]:m-0 [&_dd]:mb-2 [&_dt]:text-mute">
          {children}
          <dt>Видеокарта</dt>
          <dd className="num">{needsCard(p) ? `нужно ${p.vramGb} ГБ памяти` : 'не нужна, считает процессор'}</dd>
          <dt>Время</dt>
          {/* Своих замеров в типе Pipeline нет, поэтому честно: это число из описания. */}
          <dd className="num">~{formatDuration(p.estSeconds)} на шаг по описанию; точнее — на кнопке запуска</dd>
          <dt>Что можно настроить</dt>
          <dd>{p.params.map((x) => `${x.label}${x.required ? ' (обязательно)' : ''}`).join(', ')}</dd>
          {p.models.length > 0 && <dt>Файлы моделей</dt>}
          {p.models.length > 0 && (
            <dd><ul className="break-all font-mono">{p.models.map((m) => <li key={m} className={p.check?.missing.includes(m) ? 'text-st-fail' : ''}>{m}{p.check?.missing.includes(m) && ' — нет на диске'}</li>)}</ul></dd>
          )}
          <dt>Имя для запуска через API</dt>
          <dd className="font-mono">{p.id}</dd>
        </dl>
      </details>
    </article>
  )
}

/** Готов ли пайплайн к работе; у программы без видеокарты сверять нечего. */
export function checkText(p: Pipeline): { text: string; help: string; tone: 'ok' | 'fail' | 'queued' } {
  if (!needsCard(p)) return { text: 'Готов к работе', help: 'Считает процессор: ComfyUI ему не нужен', tone: 'ok' }
  if (!p.check) return { text: 'Ещё не проверяли', help: 'ComfyUI был выключен, сверить ноды и модели было не с чем', tone: 'queued' }
  if (p.check.ok) return { text: 'Готов к работе', help: 'Ноды и модели на месте', tone: 'ok' }
  return { text: `Нет файла: ${p.check.missing.map((m) => m.split('/').pop()).join(', ')}`, help: p.check.missing.join('\n'), tone: 'fail' }
}
