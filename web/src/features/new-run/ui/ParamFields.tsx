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

export function SelectField({ param, value, onChange }: { param: PipelineParam; value: string; onChange: (v: string) => void }) {
  const id = useId()
  return (
    <Field param={param} htmlFor={id}>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value)} className={`${inputCls} font-sans`}>
        {param.options?.map((o) => <option key={o}>{o}</option>)}
      </select>
    </Field>
  )
}
