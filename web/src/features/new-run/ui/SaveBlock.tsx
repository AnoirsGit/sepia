import { useEffect, useId, useRef, useState } from 'react'
import type { NewRun } from '@contract'
import { PLACEHOLDERS, defaultPattern } from '@/shared/lib/naming'
import { FormRow } from '@/shared/ui/FormRow'
import { countWord } from '@/shared/lib/format'
import { FolderPicker } from '@/features/folder-picker/ui/FolderPicker'
import { saveWhere } from '@/features/fs-browser/model/paths'
import { useRoots } from '@/features/fs-browser/model/useFs'
import { IconFolder } from '@/shared/ui/icons'
import { saveErrorField, saveErrorText, type Draft } from '../model/request'
import { useOutputDirs, usePlan } from '../model/useOutputs'

/**
 * «Куда сохранить» (docs/ui.md, «Куда сохранить»): папка внутри корня результатов, шаблон имени и живой предпросмотр.
 * Пусто — «как по умолчанию»: в запрос не попадает, сервер решит сам.
 */
export function SaveBlock({ save, onChange, onBad, compare, req }: { /** Можно ли так сохранить — чтобы кнопка запуска не звала туда, где откажут. */ onBad?: (save: Draft['save'], bad: boolean) => void; save: Draft['save']; onChange: (s: Draft['save']) => void; compare: boolean; req: NewRun | null }) {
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
  useEffect(() => { if (plan || field) onBad?.(save, !!field) }, [plan, field, save, onBad])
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
    <section aria-label="Куда сохранить" className="card form">
      <FormRow label="Папка" htmlFor={dirId} hint={elsewhere
        ? <span className="break-all">корень: {saveWhere(roots, { root: save.root, dir: '' })}</span>
        : dirs && <span className="break-all">корень: <span className="font-mono">{dirs.root}</span></span>}>
        <div className="flex items-center gap-2">
          <input
            id={dirId} list={listId} value={save.dir} onChange={(e) => onChange({ ...save, dir: e.target.value })}
            placeholder="выбери или впиши новую" autoComplete="off" aria-invalid={field === 'dir'} aria-describedby={field === 'dir' ? `${dirId}-err` : undefined}
            className="field flex-1"
          />
          <datalist id={listId}>{dirs?.dirs.map((d) => <option key={d} value={d} />)}</datalist>
          <button type="button" onClick={() => setPicking(true)} className="btn">
            <IconFolder />Выбрать…
          </button>
        </div>
        {save.onTaken === 'skip' && <p className="mt-1 text-[12px] text-st-cancelling">Если имя занято, файл пропускается.</p>}
        {isNew && !elsewhere && field !== 'dir' && <p className="mt-1 text-[12px] text-mute">Такой папки ещё нет — создам при первом результате.</p>}
        {field === 'dir' && <p id={`${dirId}-err`} role="alert" className="mt-1 text-[13px] text-st-fail">{saveErrorText(error!)}</p>}
      </FormRow>

      <FormRow label="Имя" htmlFor={patId} hint="Расширение ставится само. Занятое имя не затирается: добавится -2, -3.">
        <input
          ref={patRef} id={patId} value={save.pattern} onChange={(e) => onChange({ ...save, pattern: e.target.value })}
          placeholder={def} autoComplete="off" spellCheck={false} aria-invalid={field === 'pattern'} aria-describedby={field === 'pattern' ? `${patId}-err` : undefined}
          className="field num"
        />
        <div className="mt-2 flex flex-wrap items-center gap-1.5" role="group" aria-label="Подстановки">
          {PLACEHOLDERS.map((ph) => (
            // mousedown не отдаёт фокус кнопке: курсор в поле остаётся там, где был
            <button key={ph} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => insert(ph)}
              className="chip chip-sm font-mono">
              {`{${ph}}`}
            </button>
          ))}
          {save.pattern !== '' && <button type="button" onClick={() => onChange({ ...save, pattern: '' })} className="quiet ml-1">сбросить</button>}
        </div>
        {field === 'pattern' && <p id={`${patId}-err`} role="alert" className="mt-1 text-[13px] text-st-fail">{saveErrorText(error!)}</p>}
      </FormRow>

      <FormRow label="Получится"><div aria-live="polite" className="text-[13px] leading-5 sm:pt-1.5">
        {!req ? (
          <p className="text-mute">Появится, когда выберешь файлы и заполнишь форму.</p>
        ) : error && !field ? (
          <p role="alert" className="text-st-fail">{error}</p>
        ) : plan ? (
          <>
            <ul className="flex flex-col gap-0.5 break-all font-mono text-[12px]">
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
      </div></FormRow>
      {picking && <FolderPicker value={save} compare={compare} req={req} onClose={() => setPicking(false)} onApply={(v) => { onChange(v); setPicking(false) }} />}
    </section>
  )
}
