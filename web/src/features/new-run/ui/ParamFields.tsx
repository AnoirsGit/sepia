import { useId } from 'react'
import type { PipelineParam } from '@contract'
import { FormRow } from '@/shared/ui/FormRow'
import { clampInt, randomSeed } from '../model/request'

const inputCls = 'field num'

function Field({ param, htmlFor, children, extra }: { param: PipelineParam; htmlFor: string; children: React.ReactNode; extra?: React.ReactNode }) {
  return (
    <FormRow label={param.label} htmlFor={htmlFor} required={param.required} hint={extra ?? param.hint}>{children}</FormRow>
  )
}

/**
 * Текст. У JSON (шаг 10) поле другое: высокое, моноширинное и без правки орфографии — это описание, а не подсказка.
 * Пример вставляется только в пустое поле: кнопка, которая молча стирает написанное, хуже, чем её отсутствие.
 */
export function TextField({ param, value, onChange }: { param: PipelineParam; value: string; onChange: (v: string) => void }) {
  const id = useId()
  if (param.json) {
    const filled = value.trim() !== ''
    return (
      <Field param={param} htmlFor={id}>
        <textarea id={id} rows={16} value={value} onChange={(e) => onChange(e.target.value)} spellCheck={false} autoCapitalize="off" autoCorrect="off" className="field resize-y !font-mono !text-[12px]" />
        {param.example && (
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button type="button" onClick={() => onChange(param.example!)} disabled={filled} className="btn">Вставить пример</button>
            {filled && <span className="text-[12px] text-mute">Пример встаёт только в пустое поле, чтобы не стереть написанное.</span>}
          </div>
        )}
      </Field>
    )
  }
  return (
    <Field param={param} htmlFor={id}>
      <textarea id={id} rows={3} value={value} onChange={(e) => onChange(e.target.value)} className="field" />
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
        className={`${inputCls} max-w-48`}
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
    <FormRow label={param.label} htmlFor={id} hint={param.hint}>
      <div className="flex max-w-sm gap-2">
        <input id={id} type="number" inputMode="numeric" value={Number.isNaN(value) ? '' : value} onChange={(e) => onChange(e.target.valueAsNumber)} className={inputCls} />
        <button type="button" onClick={() => onChange(randomSeed())} className="btn shrink-0">
          Случайный
        </button>
      </div>
      {count !== undefined && onCount && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label htmlFor={cid} className="text-[13px] text-mute">Сколько вариантов</label>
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
    </FormRow>
  )
}

/** `children` — то, что относится к выбранному значению: семейство файла, «показать все файлы», почему не подойдёт. */
export function SelectField({ param, value, onChange, optionLabel, blocked, children }: { param: PipelineParam; value: string; onChange: (v: string) => void; optionLabel?: (o: string) => string; blocked?: Record<string, string>; children?: React.ReactNode }) {
  const id = useId()
  return (
    <Field param={param} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="field">
        {param.options?.map((o) => <option key={o} value={o} disabled={!!blocked?.[o] && o !== value} title={blocked?.[o]}>{optionLabel?.(o) ?? o}{blocked?.[o] ? ` — ${blocked[o]}` : ''}</option>)}
      </select>
      {children}
    </Field>
  )
}

/**
 * Параметр, помеченный `compare` (модель апскейла). Выключено — обычный список; включено — несколько значений сразу,
 * и каждый файл пройдёт через каждое из них: так модели сравнивают на одном и том же кадре.
 */
export function CompareSelectField({
  param, value, onChange, vary, onVary, word, optionLabel, blocked, children,
}: {
  /** Файлы, которые показаны, но выбрать нельзя: значение — причина. */
  blocked?: Record<string, string>
  param: PipelineParam; value: string; onChange: (v: string) => void
  /** Подпись значения в списке (размер, семейство файла модели); по умолчанию — само значение. */
  optionLabel?: (o: string) => string
  vary: string[] | null; onVary: (v: string[] | null) => void
  /** Что сравниваем, во множественном числе: «модели». */
  word: string
  children?: React.ReactNode
}) {
  const id = useId()
  const options = param.options ?? []
  const on = vary !== null
  return (
    <FormRow label={param.label} htmlFor={id} hint={param.hint}>
      {!on ? (
        <div className="flex flex-wrap gap-2">
          <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className="field flex-1 basis-60">
            {options.map((o) => <option key={o} value={o} disabled={!!blocked?.[o] && o !== value}>{optionLabel?.(o) ?? o}{blocked?.[o] ? ` — ${blocked[o]}` : ''}</option>)}
          </select>
          <button type="button" onClick={() => onVary(options.filter((o) => !blocked?.[o]))} className="btn">Сравнить все {word}</button>
        </div>
      ) : (
        <fieldset id={id} className="rounded-md border border-line p-2">
          <legend className="sr-only">Какие значения сравнивать</legend>
          <div className="mb-2 flex flex-wrap gap-2">
            <button type="button" onClick={() => onVary(options.filter((o) => !blocked?.[o]))} className="btn">Сравнить все {word}</button>
            <button type="button" onClick={() => onVary([])} className="btn btn-plain">Снять все</button>
          </div>
          <div className="grid gap-1 sm:grid-cols-2">
            {options.map((o) => (
              <label key={o} className="flex min-h-8 cursor-pointer items-center gap-2 rounded px-1.5 hover:bg-raise">
                <input
                  type="checkbox" checked={vary.includes(o)} disabled={!!blocked?.[o]} className="size-4"
                  // порядок значений — как в списке пайплайна: от него зависит порядок шагов
                  onChange={(e) => onVary(options.filter((x) => (x === o ? e.target.checked : vary.includes(x))))}
                />
                <span className="num break-all text-[13px]">{optionLabel?.(o) ?? o}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      <label className="mt-2 flex w-fit cursor-pointer items-center gap-2 text-[13px] text-mute hover:text-ink">
        <input
          type="checkbox" checked={on} className="size-4"
          onChange={(e) => onVary(e.target.checked ? [value, options.find((o) => o !== value)].filter((x): x is string => !!x) : null)}
        />
        Сравнить варианты
      </label>
      {children}
    </FormRow>
  )
}

/**
 * Рамка поля: метка «из стиля», если значение пришло из выбранного набора. При сравнении стилей такие поля
 * недоступны: у каждого стиля они свои, и править одно значение для всех было бы обманом.
 */
export function FieldFrame({ fromStyle, locked, children }: { fromStyle: boolean; locked: boolean; children: React.ReactNode }) {
  if (!fromStyle) return <>{children}</>
  // При сравнении стилей поля заблокированы, а пояснение одно — наверху списка (ParamFieldList): без повторов на каждом поле.
  if (locked) return <fieldset disabled className="min-w-0 opacity-60">{children}</fieldset>
  return (
    <div>
      {children}
      <div className="mt-2 flex justify-end"><span className="badge text-accent">из стиля</span></div>
    </div>
  )
}
