// Синхронное воспроизведение двух роликов: чистые функции, сами элементы <video> трогает компонент.

/** Порог рассинхрона, после которого второй ролик перематывается: меньше — глазом не видно, а частая перемотка дёргает. */
export const DRIFT_SECONDS = 0.12

export const needsSeek = (master: number, other: number, threshold = DRIFT_SECONDS) => Math.abs(master - other) > threshold

export const clampTime = (t: number, duration: number) => Math.max(0, Math.min(Number.isFinite(duration) ? duration : t, t))

/** Шаг по кадру. Частоту кадров API не отдаёт, поэтому по умолчанию 24. */
export function stepTime(t: number, dir: 1 | -1, duration: number, fps = 24): number {
  return clampTime(t + dir / fps, duration)
}

export const SPEEDS = [0.25, 0.5, 1, 2] as const

/** «0:03.25» — минуты, секунды и сотые: по кадру листаешь, и секунд без дробной части мало. */
export function timecode(t: number): string {
  const s = Math.max(0, t)
  const m = Math.floor(s / 60)
  const rest = s - m * 60
  return `${m}:${rest.toFixed(2).padStart(5, '0')}`
}

/** Какой ролик зовём «главным»: тот, у которого звук, иначе первый. Остальные подтягиваются к нему. */
export function masterIndex(audible: number | null, count: number): number {
  return audible !== null && audible >= 0 && audible < count ? audible : 0
}
