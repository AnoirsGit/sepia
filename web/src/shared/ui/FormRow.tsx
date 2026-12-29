import type { ReactNode } from 'react'

/** Строка формы: подпись и пояснение слева, поле справа; в узком месте — столбиком (правила — `.form-row` в studio.css). */
export function FormRow({ label, htmlFor, required, hint, children }: { label: ReactNode; htmlFor?: string; required?: boolean; hint?: ReactNode; children: ReactNode }) {
  const text = <>{label}{required && <span className="text-accent" title="обязательное поле"> *</span>}</>
  return (
    <div className="form-row">
      {htmlFor ? <label htmlFor={htmlFor} className="form-label">{text}</label> : <span className="form-label">{text}</span>}
      <div className="form-control">{children}</div>
      {hint && <div className="form-hint">{hint}</div>}
    </div>
  )
}
