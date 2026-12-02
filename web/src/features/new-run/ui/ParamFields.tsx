import { useId } from 'react'
import type { PipelineParam } from '@contract'
import { clampInt, randomSeed } from '../model/request'

const inputCls = 'num min-h-9 w-full rounded border border-line bg-bg px-2 py-1.5 text-ink placeholder:text-mute'

function Field({ param, htmlFor, children, extra }: { param: PipelineParam; htmlFor: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block font-medium">
        {param.label}{param.required && <span className="text-accent"> *</span>}
      </label>
      {children}
      {(param.hint || extra) && <p className="mt-1 text-[12px] text-mute">{extra ?? param.hint}</p>}
    </div>
  )
}

export function TextField({ param, value, onChange }: { param: PipelineParam; value: string; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <Field param={param} htmlFor={id}>
      <textarea id={id} rows={3} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} font-sans`} />
    </Field>
  )
}

export function IntField({ param, value, onChange }: { param: PipelineParam; value: number; onChange: (v: number) => void }) {
  const id = useId()
  const range = param.min !== undefined && param.max !== undefined ? `от ${param.min} до ${param.max}` : undefined
  return (
    <Field param={param} htmlFor={id} extra={[param.hint, range].filter(Boolean).join(' · ') || undefined}>
      <input
        id={id} type="number" inputMode="numeric" min={param.min} max={param.max} value={Number.isNaN(value) ? '' : value}
        onChange={(e) => onChange(e.target.valueAsNumber)}
        // Зажимаем в границы, когда человек закончил печатать, а не на каждую цифру.
        onBlur={() => onChange(clampInt(param, value))}
        className={inputCls}
      />
    </Field>
  )
}

export function SeedField({
  param, value, onChange, count, onCount, max,
}: {
  param: PipelineParam; value: number; onChange: (v: number) => void
  /** Есть только у сида, по которому прогон делится на шаги. */
  count?: number; onCount?: (n: number) => void; max?: number
}) {
  const id = useId()
  const cid = useId()
  return (
    <div>
      <label htmlFor={id} className="mb-1 block font-medium">{param.label}</label>
      <div className="flex gap-2">
        <input id={id} type="number" inputMode="numeric" value={Number.isNaN(value) ? '' : value} onChange={(e) => onChange(e.target.valueAsNumber)} className={inputCls} />
        <button type="button" onClick={() => onChange(randomSeed())} className="min-h-9 shrink-0 cursor-pointer rounded border border-line px-3 hover:bg-raise">
          случайный
        </button>
      </div>
      {count !== undefined && onCount && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label htmlFor={cid} className="text-mute">Сколько вариантов</label>
          <input
            id={cid} type="number" inputMode="numeric" min={1} max={max} value={Number.isNaN(count) ? '' : count}
            onChange={(e) => onCount(e.target.valueAsNumber)}
            onBlur={() => onCount(Math.max(1, Math.min(max ?? 99, Math.round(count) || 1)))}
            className={`${inputCls} !w-20`}
          />
          <span className="num text-[12px] text-mute">
            {count > 1 && !Number.isNaN(value) ? `сиды ${value}…${value + count - 1}` : `не больше ${max}`}
          </span>
        </div>
      )}
    </div>
  )
}

export function SelectField({ param, value, onChange, optionLabel, blocked }: { param: PipelineParam; value: string; onChange: (v: string) => void; optionLabel?: (o: string) => string; blocked?: Record<string, string> }) {
  const id = useId()
  return (
    <Field param={param} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} font-sans`}>
        {param.options?.map((o) => <option key={o} value={o} disabled={!!blocked?.[o] && o !== value} title={blocked?.[o]}>{optionLabel?.(o) ?? o}{blocked?.[o] ? ` — ${blocked[o]}` : ''}</option>)}
      </select>
    </Field>
  )
}

/**
 * Параметр, помеченный `compare` (модель апскейла). Выключено — обычный список; включено — несколько значений сразу,
 * и каждый файл пройдёт через каждое из них: так модели сравнивают на одном и том же кадре.
 */
export function CompareSelectField({
  param, value, onChange, vary, onVary, word, optionLabel, blocked,
}: {
  /** Файлы, которые показаны, но выбрать нельзя: значение — причина. */
  blocked?: Record<string, string>
  param: PipelineParam; value: string; onChange: (v: string) => void
  /** Подпись значения в списке (размер, семейство файла модели); по умолчанию — само значение. */
  optionLabel?: (o: string) => string
  vary: string[] | null; onVary: (v: string[] | null) => void
  /** Что сравниваем, во множественном числе: «модели». */
  word: string
}) {
  const id = useId()
  const options = param.options ?? []
  const on = vary !== null
  return (
    <div>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2">
        <label htmlFor={id} className="font-medium">{param.label}</label>
        <label className="flex cursor-pointer items-center gap-2 text-mute">
          <input
            type="checkbox" checked={on}
            onChange={(e) => onVary(e.target.checked ? [value, options.find((o) => o !== value)].filter((x): x is string => !!x) : null)}
            className="size-4 accent-[var(--accent)]"
          />
          Сравнить варианты
        </label>
      </div>
      {!on ? (
        <div className="flex flex-wrap gap-2">
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} min-w-0 flex-1 font-sans`}>
            {options.map((o) => <option key={o} value={o} disabled={!!blocked?.[o] && o !== value}>{optionLabel?.(o) ?? o}{blocked?.[o] ? ` — ${blocked[o]}` : ''}</option>)}
          </select>
          <button type="button" onClick={() => onVary(options.filter((o) => !blocked?.[o]))} className="min-h-9 cursor-pointer rounded border border-accent px-2.5 text-accent hover:bg-accent-soft">Сравнить все {word}</button>
        </div>
      ) : (
        <fieldset id={id} className="rounded border border-line bg-panel p-2">
          <legend className="sr-only">Какие значения сравнивать</legend>
          <div className="mb-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => onVary(options.filter((o) => !blocked?.[o]))} className="min-h-9 cursor-pointer rounded border border-accent px-2.5 text-accent hover:bg-accent-soft">Сравнить все {word}</button>
            <button type="button" onClick={() => onVary([])} className="min-h-9 cursor-pointer rounded border border-line px-2.5 text-mute hover:bg-raise">Снять все</button>
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {options.map((o) => (
              <label key={o} className="flex min-h-9 cursor-pointer items-center gap-2 rounded px-1.5 hover:bg-raise">
                <input
                  type="checkbox" checked={vary.includes(o)} disabled={!!blocked?.[o]} className="size-4 accent-[var(--accent)]"
                  // порядок значений — как в списке пайплайна: от него зависит порядок шагов
                  onChange={(e) => onVary(options.filter((x) => (x === o ? e.target.checked : vary.includes(x))))}
                />
                <span className="num break-all text-[13px]">{optionLabel?.(o) ?? o}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {param.hint && <p className="mt-1 text-[12px] text-mute">{param.hint}</p>}
    </div>
  )
}

/**
 * Рамка поля: метка «из стиля», если значение пришло из выбранного набора. При сравнении стилей такие поля
 * недоступны: у каждого стиля они свои, и править одно значение для всех было бы обманом.
 */
export function FieldFrame({ fromStyle, locked, children }: { fromStyle: boolean; locked: boolean; children: React.ReactNode }) {
  if (!fromStyle) return <>{children}</>
  // При сравнении стилей поля заблокированы, а пояснение одно — наверху списка (ParamFieldList): без повторов на каждом поле.
  if (locked) return <fieldset disabled className="m-0 border-0 p-0 opacity-60">{children}</fieldset>
  return (
    <div>
      <div className="mb-1 flex justify-end"><span className="rounded-full border border-accent px-2 text-[11px] text-accent">из стиля</span></div>
      {children}
    </div>
  )
}
