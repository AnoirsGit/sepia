import type { ApiError } from '@contract'

/** Ошибка API как исключение: одно тело на все отказы (docs/contract.md, «Ошибки»). */
export class ApiFail extends Error implements ApiError {
  error: string
  stage?: number | string
  constructor(body: ApiError) {
    super(body.message)
    this.error = body.error
    this.stage = body.stage
  }
}

/** Текст ошибки для человека: что случилось; для not_implemented — когда заработает. */
export function errorText(e: unknown): string {
  if (e instanceof ApiFail) {
    return e.error === 'not_implemented' && e.stage ? `${e.message} Заработает на шаге ${e.stage}.` : e.message
  }
  return e instanceof Error ? e.message : 'Что-то пошло не так.'
}
