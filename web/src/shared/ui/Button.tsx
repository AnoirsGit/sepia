import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { Api } from '@contract'
import { stageInfo } from '../api'
import { StageTag } from './StageTag'

type Variant = 'primary' | 'ghost' | 'danger'
const VARIANT: Record<Variant, string> = {
  primary: 'bg-accent text-accent-ink hover:brightness-110',
  ghost: 'border border-line text-ink hover:bg-raise',
  danger: 'border border-st-fail text-st-fail hover:bg-st-fail/10',
}

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  /** Метод API, от которого зависит кнопка: пока он не живой, кнопка подписана «шаг N», а против сервера — выключена. */
  method?: keyof Api
  children: ReactNode
}

export function Button({ variant = 'ghost', method, disabled, className = '', children, ...rest }: Props) {
  const stage = method ? stageInfo(method) : null
  const off = disabled || stage?.locked
  return (
    <button
      {...rest}
      disabled={off}
      title={stage?.locked ? `Заработает на ${stage.label}` : rest.title}
      // Выключенная остаётся читаемой (не прозрачной в ноль): её нужно видеть, чтобы знать, что будет.
      className={`inline-flex min-h-9 items-center justify-center gap-2 rounded px-3 py-1.5 font-medium transition ${VARIANT[variant]} ${
        off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer'
      } ${className}`}
    >
      {children}
      {method && <StageTag method={method} />}
    </button>
  )
}
