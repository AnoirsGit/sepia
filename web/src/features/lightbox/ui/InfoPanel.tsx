import { useEffect, useState, type MouseEvent, type ReactNode, type Ref } from 'react'
import { Link } from 'react-router'
import { TaskIcon } from '@/entities/task/ui/TaskIcon'
import { originalUrl } from '@/shared/api'
import { IconChevronDown, IconChevronRight, IconChevronUp, IconClose, IconCompare, IconDownload, IconRepeat, IconStar } from '@/shared/ui/icons'
import { SafeImg, SafeVideo } from '@/shared/ui/SafeMedia'
import { copyText } from '../lib/copy'
import type { InfoRow, InfoText, NextTask, StepInfo } from '../lib/stepInfo'
import type { LbCandidate, LbFile } from '../model/store'
import { Thumbs } from './Thumbs'

/** Текст длиннее трёх строк панели сворачиваем: подсказка не должна сдвигать «Дальше» за край. */
export const isLong = (t: string) => t.length > 130 || t.split('\n').length > 3

function Copy({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false)
  useEffect(() => setDone(false), [text])
  return <button type="button" onClick={() => void copyText(text).then(() => setDone(true))} className="quiet inline-flex shrink-0 items-center pointer-coarse:min-h-10"><span role="status">{done ? 'Скопировано' : label}</span></button>
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h3 className="mb-1.5 text-[12px] font-medium text-mute">{title}</h3>
    {children}
  </section>
)

const box = 'rounded-[var(--r-md)] bg-[var(--field)] px-3'

const Rows = ({ rows }: { rows: InfoRow[] }) => (
  <dl className="m-0 py-1">
    {rows.map((r) => (
      <div key={r.label} className="flex items-baseline justify-between gap-4 py-1 text-[13px]">
        <dt className="shrink-0 text-mute">{r.label}</dt>
        <dd className="num m-0 min-w-0 text-right [overflow-wrap:anywhere]">{r.value}</dd>
      </div>
    ))}
  </dl>
)

function TextBlock({ t, open, onOpen }: { t: InfoText; open: boolean; onOpen: () => void }) {
  const long = isLong(t.text)
  return (
    <div className="py-2 text-[13px]">
      <div className="mb-1 flex items-baseline justify-between gap-3"><span className="text-mute">{t.label}</span><Copy text={t.text} label="Скопировать" /></div>
      <p className={`m-0 whitespace-pre-wrap [overflow-wrap:anywhere] ${t.mono ? 'font-mono text-[12px]' : ''} ${long && !open ? 'line-clamp-3' : ''} ${open ? 'max-h-80 overflow-y-auto' : ''}`}>{t.text}</p>
      {long && <button type="button" aria-expanded={open} onClick={onOpen} className="quiet mt-1 inline-flex items-center pointer-coarse:min-h-10">{open ? 'свернуть' : 'показать целиком'}</button>}
    </div>
  )
}

/**
 * Панель просмотра: что это, чем сделано и что дальше. На широком экране стоит справа от картинки, на узком выезжает
 * снизу по «Подробнее». Кнопки прибиты к низу: до них не надо листать.
 */
export function InfoPanel({ ref, file, cand, at, where, info, facts, path, next, download, runPath, repeat, comparePath, sheet, openText, onText, onPick, onFile, onStar, onClose, onHide, onLeave }: {
  ref: Ref<HTMLElement>
  file: LbFile; cand: LbCandidate; at: number
  where: string // «Акварель · вариант 2 из 5 · файл 1 из 3»
  info: StepInfo | null; facts: InfoRow[]; path: string | null; next: NextTask[]
  download: { url: string; name: string }; runPath: string | null; repeat: string | null
  comparePath: string | null // все результаты этого исходника рядом, из любых прогонов
  sheet: boolean // узкий экран: панель выехала
  openText: string | null; onText: (label: string | null) => void
  onPick: (i: number) => void
  onFile: { up: (() => void) | null; down: (() => void) | null } | null // null — файл один, листать нечего
  onStar: (() => void) | null
  onClose: () => void; onHide: () => void; onLeave: (e: MouseEvent) => void
}) {
  const starred = !!cand.star?.starred
  const made: InfoRow[] = info ? [
    { label: 'Задача', value: info.task },
    ...(info.model ? [{ label: 'Модель', value: info.model }] : []),
    ...(info.style ? [{ label: 'Стиль', value: info.style }] : []),
    ...info.params,
    ...info.loras.map((l) => ({ label: `LoRA ${l.label}`, value: l.value })),
  ] : []
  return (
    <aside
      ref={ref} tabIndex={-1} aria-label="Сведения о файле"
      className={`absolute z-20 flex flex-col overflow-hidden border border-line bg-panel text-ink shadow-[var(--shadow)] outline-none
        max-lg:inset-x-0 max-lg:bottom-0 max-lg:max-h-[85dvh] max-lg:rounded-t-[var(--r-xl)] max-lg:transition-[translate,visibility] max-lg:duration-200 ${sheet ? '' : 'max-lg:invisible max-lg:translate-y-full'}
        lg:inset-y-3 lg:right-3 lg:w-[352px] lg:rounded-[var(--r-xl)]`}
    >
      <header className="border-b border-line px-4 pb-3 pt-3">
        <div className="flex items-start gap-2">
          <h2 className="m-0 line-clamp-2 min-w-0 flex-1 pt-1.5 text-[15px] font-semibold leading-5 [overflow-wrap:anywhere]" title={file.title}>{file.title}</h2>
          <button type="button" onClick={onClose} aria-label="Закрыть просмотр" title="Закрыть (Esc)" className="btn btn-plain btn-icon -mr-2 shrink-0 max-lg:hidden"><IconClose /></button>
          <button type="button" onClick={onHide} aria-label="Свернуть сведения" className="btn btn-plain btn-icon -mr-2 shrink-0 lg:hidden"><IconChevronDown size={20} /></button>
        </div>
        <p className="num m-0 mt-0.5 text-[12px] text-mute">{where}</p>
        {(onStar || onFile) && (
          <div className="mt-2.5 flex items-center gap-2">
            {onStar && <button type="button" aria-pressed={starred} onClick={onStar} title="Клавиша F" className={`chip ${starred ? '!text-st-cancelling' : ''}`}><IconStar filled={starred} />{starred ? 'Отмечено' : 'Отметить'}</button>}
            {onFile && (
              <span className="ml-auto flex items-center gap-1">
                <button type="button" onClick={onFile.up ?? undefined} disabled={!onFile.up} aria-label="Предыдущий файл" title="Предыдущий файл (↑)" className="btn btn-plain btn-icon"><IconChevronUp size={18} /></button>
                <button type="button" onClick={onFile.down ?? undefined} disabled={!onFile.down} aria-label="Следующий файл" title="Следующий файл (↓)" className="btn btn-plain btn-icon"><IconChevronDown size={18} /></button>
              </span>
            )}
          </div>
        )}
      </header>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain px-4 py-3">
        {file.candidates.length > 1 && <div className="max-lg:hidden"><Section title="Варианты"><Thumbs list={file.candidates} at={at} onPick={onPick} /></Section></div>}

        {info && (
          <Section title="Чем сделано">
            <div className={`${box} divide-y divide-line`}>
              <Rows rows={made} />
              {info.inputs.length > 0 && (
                <ul className="m-0 flex list-none flex-wrap gap-3 px-0 py-2.5">
                  {info.inputs.map((i) => (
                    <li key={i.label} className="w-20 text-[11px] leading-4 text-mute">
                      {i.kind === 'video' ? <SafeVideo src={`${originalUrl(i.name)}#t=0.1`} muted preload="metadata" className="aspect-square w-full rounded-[var(--r)] bg-raise object-cover" /> : <SafeImg src={originalUrl(i.name)} alt="" loading="lazy" fit="cover" className="aspect-square w-full rounded-[var(--r)] bg-raise" />}
                      <span className="mt-1 block [overflow-wrap:anywhere]">{i.label}</span>
                    </li>
                  ))}
                </ul>
              )}
              {info.texts.map((t) => <TextBlock key={t.label} t={t} open={openText === t.label} onOpen={() => onText(openText === t.label ? null : t.label)} />)}
            </div>
          </Section>
        )}

        {next.length > 0 && (
          <Section title="Дальше с этим файлом">
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {next.map((n) => (
                <li key={n.id}>
                  <Link to={n.to} replace onClick={onLeave} className="row !min-h-12 !py-1.5">
                    <span className="text-mute"><TaskIcon id={n.id} /></span>
                    <span className="min-w-0 flex-1"><span className="block text-[13px] font-medium leading-[1.125rem]">{n.label}</span><span className="block truncate text-[12px] leading-4 text-mute">{n.phrase}</span></span>
                    <span className="text-mute"><IconChevronRight /></span>
                  </Link>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title="Файл">
          <div className={`${box} divide-y divide-line`}>
            {facts.length > 0 && <Rows rows={facts} />}
            <div className="py-2 text-[13px]">
              {path ? (
                <>
                  <div className="mb-1 flex items-baseline justify-between gap-3"><span className="text-mute">Где лежит</span><Copy text={path} label="Скопировать путь" /></div>
                  <p className="m-0 font-mono text-[12px] [overflow-wrap:anywhere]">{path}</p>
                </>
              ) : <span className="text-mute">Лежит среди загруженных</span>}
            </div>
          </div>
        </Section>
      </div>

      <footer className="flex flex-col gap-2 border-t border-line px-4 pt-3" style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }}>
        <div className="flex gap-2">
          <a href={download.url} download={download.name} className="btn btn-lg flex-1 !border-transparent !bg-ink !font-semibold !text-bg hover:opacity-85"><IconDownload />Скачать</a>
          {runPath && <Link to={runPath} replace onClick={onLeave} className="btn btn-lg">Открыть прогон</Link>}
        </div>
        {repeat && <Link to={repeat} replace onClick={onLeave} className="btn"><IconRepeat />Повторить с другими настройками</Link>}
        {comparePath && <Link to={comparePath} replace onClick={onLeave} className="btn"><IconCompare />Сравнить всё из этого файла</Link>}
      </footer>
    </aside>
  )
}
