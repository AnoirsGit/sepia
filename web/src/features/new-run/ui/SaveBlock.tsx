import { useId, useRef, useState } from 'react'
import type { NewRun } from '@contract'
import { PLACEHOLDERS, defaultPattern } from '@/shared/lib/naming'
import { Panel } from '@/shared/ui/Panel'
import { countWord } from '@/shared/lib/format'
import { FolderPicker } from '@/features/folder-picker/ui/FolderPicker'
import { saveWhere } from '@/features/fs-browser/model/paths'
import { useRoots } from '@/features/fs-browser/model/useFs'
import { IconFolder } from '@/shared/ui/icons'
import { saveErrorField, saveErrorText, type Draft } from '../model/request'
import { useOutputDirs, usePlan } from '../model/useOutputs'

const input = 'num min-h-9 w-full rounded border border-line bg-bg px-2 py-1.5 text-ink placeholder:text-mute'

/**
 * «Куда сохранить» (docs/ui.md §2): папка внутри корня результатов, шаблон имени и живой предпросмотр.
 * Пусто — «как по умолчанию»: в запрос не попадает, сервер решит сам.
 */
export function SaveBlock({ save, onChange, compare, req }: { save: Draft['save']; onChange: (s: Draft['save']) => void; compare: boolean; req: NewRun | null }) {
  const dirId = useId()
  const listId = useId()
  const patId = useId()
  const patRef = useRef<HTMLInputElement>(null)
  const dirs = useOutputDirs()
  const roots = useRoots()
  const [picking, setPicking] = useState(false)
  const elsewhere = !!save.root && save.root !== 'outputs'
  const { plan, error } = usePlan(req)
  const field = error ? saveErrorField(error) : null
  const def = defaultPattern(compare)
  const isNew = save.dir.trim() !== '' && !!dirs && !dirs.dirs.includes(save.dir.trim())

  // Подстановка вставляется в место курсора, а не в конец: так шаблон собирают нажатиями.
  function insert(ph: string) {
    const el = patRef.current
    const cur = save.pattern === '' ? def : save.pattern
    const a = el?.selectionStart ?? cur.length
    const b = el?.selectionEnd ?? cur.length
    const next = cur.slice(0, a) + `{${ph}}` + cur.slice(b)
    onChange({ ...save, pattern: next })
    requestAnimationFrame(() => { el?.focus(); const pos = a + ph.length + 2; el?.setSelectionRange(pos, pos) })
  }

  return (
    <Panel className="flex flex-col gap-3 p-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-widest text-mute">Куда сохранить</h3>

      <div>
        <label htmlFor={dirId} className="mb-1 block font-medium">Папка</label>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <input
            id={dirId} list={listId} value={save.dir} onChange={(e) => onChange({ ...save, dir: e.target.value })}
            placeholder="выбери или впиши новую" autoComplete="off" aria-invalid={field === 'dir'} aria-describedby={field === 'dir' ? `${dirId}-err` : undefined}
            className={`${input} min-w-0 flex-1 basis-56 font-sans`}
          />
          <datalist id={listId}>{dirs?.dirs.map((d) => <option key={d} value={d} />)}</datalist>
          <button type="button" onClick={() => setPicking(true)} className="inline-flex min-h-9 cursor-pointer items-center gap-1.5 rounded border border-line px-3 hover:bg-raise">
            <IconFolder size={16} />Выбрать…
          </button>
          {elsewhere
            ? <span className="break-all text-[12px] text-accent">корень: {saveWhere(roots, { root: save.root, dir: '' })}</span>
            : dirs && <span className="break-all font-mono text-[12px] text-mute">корень: {dirs.root}</span>}
        </div>
        {save.onTaken === 'skip' && <p className="mt-1 text-[12px] text-st-cancelling">Если имя занято, файл пропускается.</p>}
        {isNew && !elsewhere && <p className="mt-1 text-[12px] text-mute">Такой папки ещё нет — создам при первом результате.</p>}
        {field === 'dir' && <p id={`${dirId}-err`} role="alert" className="mt-1 text-st-fail">{saveErrorText(error!)}</p>}
      </div>

      <div>
        <div className="mb-1 flex items-baseline justify-between gap-2">
          <label htmlFor={patId} className="font-medium">Имя</label>
          {save.pattern !== '' && <button type="button" onClick={() => onChange({ ...save, pattern: '' })} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">сбросить</button>}
        </div>
        <input
          ref={patRef} id={patId} value={save.pattern} onChange={(e) => onChange({ ...save, pattern: e.target.value })}
          placeholder={def} autoComplete="off" spellCheck={false} aria-invalid={field === 'pattern'} aria-describedby={field === 'pattern' ? `${patId}-err` : undefined}
          className={input}
        />
        <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Подстановки">
          {PLACEHOLDERS.map((ph) => (
            // mousedown не отдаёт фокус кнопке: курсор в поле остаётся там, где был
            <button key={ph} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(ph)}
              className="num min-h-8 cursor-pointer rounded-full border border-line px-2.5 text-[12px] text-mute hover:bg-raise hover:text-ink">
              {`{${ph}}`}
            </button>
          ))}
        </div>
        <p className="mt-1 text-[12px] text-mute">Расширение ставится само. Занятое имя не затирается: добавится -2, -3.</p>
        {field === 'pattern' && <p id={`${patId}-err`} role="alert" className="mt-1 text-st-fail">{saveErrorText(error!)}</p>}
      </div>

      <div aria-live="polite">
        <div className="mb-1 text-[11px] font-semibold uppercase tracking-widest text-mute">Получится</div>
        {!req ? (
          <p className="text-mute">Появится, когда выберешь файлы и заполнишь форму.</p>
        ) : error && !field ? (
          <p role="alert" className="text-st-fail">{error}</p>
        ) : plan ? (
          <>
            <ul className="flex flex-col gap-0.5 break-all font-mono text-[13px]">
              {plan.files.slice(0, 3).map((f, i) => <li key={i}>{f.path}</li>)}
            </ul>
            {plan.files.length > 3 && <p className="mt-0.5 text-[12px] text-mute">… ещё {countWord(plan.files.length - 3, 'файл', 'файла', 'файлов')}</p>}
            {plan.warnings.length > 0 && (
              <ul className="mt-1.5 flex flex-col gap-0.5 text-st-cancelling">
                {plan.warnings.slice(0, 3).map((w, i) => <li key={i}>⚠ {w}</li>)}
                {plan.warnings.length > 3 && <li>… и ещё {countWord(plan.warnings.length - 3, 'предупреждение', 'предупреждения', 'предупреждений')}</li>}
              </ul>
            )}
          </>
        ) : field ? (
          <p className="text-mute">Исправь поле выше — покажу имена.</p>
        ) : (
          <p className="text-mute">Считаю…</p>
        )}
      </div>
      {picking && <FolderPicker value={save} compare={compare} req={req} onClose={() => setPicking(false)} onApply={(v) => { onChange(v); setPicking(false) }} />}
    </Panel>
  )
}
