import type { ButtonHTMLAttributes, ReactNode } from 'react'
import type { Api } from '@contract'
import { stageInfo } from '../api'
import { StageTag } from './StageTag'

type Variant = 'primary' | 'ghost' | 'danger'
const VARIANT: Record<Variant, string> = { primary: 'btn-primary', ghost: '', danger: 'btn-danger' }

interface Props extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  /** Метод API, от которого зависит кнопка: пока он не живой, кнопка подписана «шаг N», а против сервера — выключена. */
  method?: keyof Api
  children: ReactNode
}

export function Button({ variant = 'ghost', method, disabled, className = '', children, ...rest }: Props) {
  const stage = method ? stageInfo(method) : null
  return (
    <button
      type="button" {...rest}
      disabled={disabled || stage?.locked}
      title={stage?.locked ? 'Пока недоступно' : rest.title}
      className={`btn ${VARIANT[variant]} ${className}`}
    >
      {children}
      {method && <StageTag method={method} />}
    </button>
  )
}
