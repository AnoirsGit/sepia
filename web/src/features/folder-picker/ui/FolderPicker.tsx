import { useCallback, useMemo, useState } from 'react'
import type { FsListing, NewRun } from '@contract'
import { Sheet } from '@/features/fs-browser/ui/Sheet'
import { FsBrowser } from '@/features/fs-browser/ui/FsBrowser'
import { formatFree } from '@/features/fs-browser/model/paths'
import { saveToRequest, type SaveDraft } from '@/features/new-run/model/request'
import { usePlan } from '@/features/new-run/model/useOutputs'
import { countWord } from '@/shared/lib/format'
import { defaultPattern } from '@/shared/lib/naming'
import { addPlaceholder, PLACEHOLDER_HINT, removePart, splitPattern, unusedPlaceholders } from '../model/pattern'

const chip = 'inline-flex min-h-8 items-center gap-1 rounded-full border px-2.5 text-[12px]'

/**
 * «Куда сохранить» (docs/ui.md §2): окно с местами, деревом папок и шаблоном имени из чипов.
 * Ничего не применяет, пока не нажато «Сохранять сюда»: правка шаблона и переходы по папкам — черновик.
 */
export function FolderPicker({ value, compare, req, onApply, onClose }: { value: SaveDraft; compare: boolean; req: NewRun | null; onApply: (v: SaveDraft) => void; onClose: () => void }) {
  const [where, setWhere] = useState({ root: value.root || 'outputs', path: value.dir.trim() })
  const [pattern, setPattern] = useState(value.pattern)
  const [onTaken, setOnTaken] = useState<'suffix' | 'skip'>(value.onTaken ?? 'suffix')
  const [listing, setListing] = useState<FsListing | null>(null)
  const go = useCallback((root: string, path: string) => setWhere({ root, path }), [])

  const draft: SaveDraft = { root: where.root, dir: where.path, pattern, onTaken }
  const planReq = useMemo<NewRun | null>(() => (req ? { ...req, save: saveToRequest(draft) ?? undefined } : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [req, where.root, where.path, pattern, onTaken])
  const { plan, error } = usePlan(planReq)
  const def = defaultPattern(compare)
  const shown = pattern === '' ? def : pattern
  const parts = splitPattern(shown)
  const writable = listing?.mode === 'rw'
  const skips = plan?.files.filter((f) => f.skip).length ?? 0

  return (
    <Sheet title="Куда сохранить" onClose={onClose}
      footer={
        <div className="flex flex-col gap-2">
          {listing && <p className="text-[12px] text-mute">{formatFree(listing.freeBytes)}</p>}
          <button type="button" disabled={!writable} onClick={() => onApply({ ...draft, root: where.root === 'outputs' ? undefined : where.root })}
            className="min-h-12 w-full cursor-pointer rounded-lg border border-accent bg-accent px-4 text-[15px] font-medium text-accent-ink disabled:cursor-not-allowed disabled:opacity-50">
            {writable || !listing ? 'Сохранять сюда' : 'Сюда писать нельзя: только чтение'}
          </button>
        </div>
      }>
      <FsBrowser mode="folder" where={where} onGo={go} onListing={setListing} />

      <div className="flex flex-col gap-4 border-t border-line p-4">
        <section aria-label="Имя файла">
          <div className="mb-1.5 flex items-baseline justify-between gap-2">
            <h3 className="text-[11px] font-semibold uppercase tracking-widest text-mute">Имя файла</h3>
            {pattern !== '' && <button type="button" onClick={() => setPattern('')} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">по умолчанию</button>}
          </div>
          <ul className="flex flex-wrap gap-1.5" aria-label="Из чего собрано имя">
            {parts.map((p, i) => (
              <li key={i}>
                {p.kind === 'ph'
                  ? <span className={`${chip} num border-accent bg-accent-soft text-accent`} title={PLACEHOLDER_HINT[p.value as keyof typeof PLACEHOLDER_HINT]}>
                      {`{${p.value}}`}
                      <button type="button" aria-label={`Убрать {${p.value}}`} onClick={() => setPattern(removePart(shown, i))} className="ml-0.5 cursor-pointer px-0.5 text-[14px] leading-none hover:text-ink">×</button>
                    </span>
                  : <span className={`${chip} num border-line bg-panel text-mute`}>{p.value.replace(/ /g, '␣')}</span>}
              </li>
            ))}
            {parts.length === 0 && <li className="text-mute">пусто</li>}
          </ul>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label="Добавить в имя">
            {unusedPlaceholders(shown).map((ph) => (
              <button key={ph} type="button" onClick={() => setPattern(addPlaceholder(shown, ph))} title={PLACEHOLDER_HINT[ph]}
                className={`${chip} num cursor-pointer border-line text-mute hover:bg-raise hover:text-ink`}>+ {`{${ph}}`}</button>
            ))}
          </div>
          <label className="mt-2 block text-[12px] text-mute">
            Или впиши сам
            <input value={pattern} onChange={(e) => setPattern(e.target.value)} placeholder={def} autoComplete="off" spellCheck={false}
              className="num mt-1 min-h-10 w-full rounded border border-line bg-bg px-2 py-1.5 text-[14px] text-ink placeholder:text-mute" />
          </label>
        </section>

        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-mute">Если такое имя уже занято</legend>
          {([['suffix', 'Добавить -2, -3 (готовое не затираем)'], ['skip', 'Пропустить: не считать этот файл']] as const).map(([v, text]) => (
            <label key={v} className="flex min-h-9 cursor-pointer items-center gap-2">
              <input type="radio" name="onTaken" checked={onTaken === v} onChange={() => setOnTaken(v)} className="size-4 accent-[var(--accent)]" />{text}
            </label>
          ))}
        </fieldset>

        <section aria-live="polite" aria-label="Получится">
          <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-mute">Получится</h3>
          {!req ? <p className="text-mute">Появится, когда выберешь файлы и заполнишь форму.</p>
            : error ? <p role="alert" className="text-st-fail">{error}</p>
            : plan ? (
              <>
                <ul className="flex flex-col gap-0.5 break-all font-mono text-[13px]">
                  {plan.files.slice(0, 4).map((f, i) => <li key={i} className={f.skip ? 'text-mute line-through' : ''}>{f.path}{f.skip && <span className="ml-2 font-sans no-underline">пропуск</span>}</li>)}
                </ul>
                {plan.files.length > 4 && <p className="mt-0.5 text-[12px] text-mute">… ещё {countWord(plan.files.length - 4, 'файл', 'файла', 'файлов')}</p>}
                {skips > 0 && <p className="mt-1 text-st-cancelling">Пропустится: {countWord(skips, 'файл', 'файла', 'файлов')} — имя занято.</p>}
              </>
            ) : <p className="text-mute">Считаю…</p>}
        </section>
      </div>
    </Sheet>
  )
}
