import type { RunStatus, StepStatus } from '@contract'
import type { Tone } from '@/shared/ui/StateBadge'

// Названия — ровно из docs/ui.md. Новых слов не вводим.
export const RUN_LABEL: Record<RunStatus, string> = {
  running: 'идёт',
  queued: 'в очереди',
  waiting_approval: 'дорого — подтверди',
  cancelling: 'останавливается',
  succeeded: 'готово',
  failed: 'упало',
  cancelled: 'остановлено',
}

export const RUN_TONE: Record<RunStatus, Tone> = {
  running: 'running', queued: 'queued', waiting_approval: 'approval', cancelling: 'cancelling',
  succeeded: 'ok', failed: 'fail', cancelled: 'stopped',
}

export const STEP_LABEL: Record<StepStatus, string> = {
  pending: 'ждёт',
  submitting: 'отправляется',
  submitted: 'идёт',
  succeeded: 'готово',
  failed: 'упало',
  cancelled: 'остановлено',
  unknown: 'исход неизвестен',
  skipped: 'пропущено',
}

export const STEP_TONE: Record<StepStatus, Tone> = {
  pending: 'queued', submitting: 'running', submitted: 'running', succeeded: 'ok',
  failed: 'fail', cancelled: 'stopped', unknown: 'unknown', skipped: 'stopped',
}

/** Простыми словами, что значит `unknown` и что система делает сама (правило 2 контракта). */
export const UNKNOWN_EXPLAIN =
  'Ответ потерялся. Проверяю, приняла ли карта задачу. Заново не отправляю: сначала сверка. Не нашла — посмотри вручную в очереди ComfyUI: задача могла пройти; решай, повторять ли шаг.'

/** Упал, но часть шагов готова: «готово частично», а не просто «упало». */
export const isPartial = (r: { status: RunStatus; doneSteps: number; steps: number }) =>
  r.status === 'failed' && r.doneSteps > 0 && r.doneSteps < r.steps

export const isFinished = (s: RunStatus) => s === 'succeeded' || s === 'failed' || s === 'cancelled'
export const isActive = (s: RunStatus) => s === 'running' || s === 'cancelling'

/** Слова события для человека. Чего не знаем — пишем как есть, но не прячем. */
export function eventText(type: string, payload: Record<string, unknown>): string {
  const seq = payload.seq as number | undefined
  switch (type) {
    case 'run.queued': return 'прогон поставлен в очередь'
    case 'run.claimed': return 'прогон взят в работу'
    case 'run.waiting_comfy': {
      // Причина от gate («пауза до 03:00», «жду ComfyUI: запускается…») — готовая фраза; прежняя «не отвечает» — с приставкой.
      const why = typeof payload.reason === 'string' ? payload.reason : ''
      return !why || why === 'не отвечает' || why.startsWith('ComfyUI не отвечает') ? `жду ComfyUI: ${why || 'не отвечает'}` : why
    }
    case 'run.comfy_back': return 'ComfyUI снова отвечает'
    case 'run.reclaimed': return 'воркер упал, прогон подобрал другой'
    case 'run.planned': return `имена файлов записаны в журнал${typeof payload.files === 'number' ? `: ${payload.files}` : ''}`
    case 'step.submitted': return `шаг ${seq} отправлен`
    case 'step.progress': return `шаг ${seq}: ${payload.progress}%`
    case 'step.succeeded': return `шаг ${seq} готов${payload.seconds ? ` за ${payload.seconds} с` : ''}`
    case 'step.failed': return `шаг ${seq} упал${payload.error ? `: ${payload.error}` : ''}`
    case 'step.retrying': {
      // Шаг 13з: попытка упала, будет следующая. Что меняется — ступень лестницы, тот же граф или пауза.
      const values = payload.values && typeof payload.values === 'object' ? Object.entries(payload.values as Record<string, unknown>).map(([k, v]) => `${k} ${v}`).join(', ') : ''
      const next = payload.how === 'ladder' ? `полегче, ступень ${payload.rung}${values ? `: ${values}` : ''}`
        : payload.how === 'once' ? 'с теми же параметрами' : `через ${(Number(payload.delayMs ?? 0) / 1000).toFixed(1)} с`
      return `шаг ${seq}: попытка ${payload.try ?? '?'} упала (${payload.failure ?? 'сбой'}) — повтор ${next}`
    }
    case 'step.skipped': return `шаг ${seq} пропущен: ${payload.reason ?? 'имя занято'}`
    case 'step.unknown': return `шаг ${seq}: ответ потерялся, исход неизвестен`
    case 'step.reconciled': return `шаг ${seq}: сверка нашла задачу у карты, заново не отправляю`
    case 'step.cancelled': return `шаг ${seq} остановлен${Number(payload.gpuSeconds) > 0 ? `, карта успела отработать ${payload.gpuSeconds} с` : ', карта его не считала'}`
    case 'run.waiting_approval': return `жду согласия: ${payload.reason ?? 'цена выше лимита'}${typeof payload.credits === 'number' ? ` — нужно ${payload.credits} с карты, разрешено ${payload.budget ?? '?'}` : ''}`
    case 'run.approved': return `согласие получено${typeof payload.maxCredits === 'number' ? `: до ${payload.maxCredits} с карты` : ''}`
    case 'approval.granted': return `согласие записано${typeof payload.maxCredits === 'number' ? `: до ${payload.maxCredits} с карты` : ''}, одноразовое`
    case 'approval.used': return 'согласие потрачено: прогон начат по нему'
    case 'run.cancel_requested': return 'нажат «Стоп», гашу задачу у карты'
    case 'run.cancelled': return `прогон остановлен${typeof payload.spentCredits === 'number' ? `, списано ${payload.spentCredits} с` : ''}`
    case 'run.succeeded': return 'прогон готов'
    case 'run.failed': return `прогон упал${payload.error ? `: ${payload.error}` : ''}`
    default: return type
  }
}

/**
 * Номер попытки для человека (шаг 6б): первая — 1, каждая следующая — после падения воркера (`run.reclaimed`).
 * `attempt` с сервера не годится: он считает захваты, и «ComfyUI не отвечает» давало «попытка 12» без единого падения.
 */
export const attemptNumber = (run: { reclaims: number }): number => run.reclaims + 1
