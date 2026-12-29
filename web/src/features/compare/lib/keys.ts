// Клавиши окна сравнения (docs/ui.md, «Сравнение»): 1–9 — вариант на стороне Б, 0 — оригинал на стороне А, пробел — мигнуть,
// ← → — соседний файл, + − — масштаб, F — по размеру.

export type KeyAction =
  | { type: 'variant'; index: number } // 0-based среди вариантов
  | { type: 'original' }
  | { type: 'blink' }
  | { type: 'prev' }
  | { type: 'next' }
  | { type: 'zoomIn' }
  | { type: 'zoomOut' }
  | { type: 'fit' }
  | { type: 'help' }
  | { type: 'play' }
  | { type: 'step'; dir: 1 | -1 }

export function keyAction(e: { key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean }): KeyAction | null {
  if (e.ctrlKey || e.metaKey || e.altKey) return null // не мешаем сочетаниям браузера
  const k = e.key
  if (/^[1-9]$/.test(k)) return { type: 'variant', index: Number(k) - 1 }
  switch (k) {
    case '0': return { type: 'original' }
    case ' ': return { type: 'blink' }
    case 'ArrowLeft': return { type: 'prev' }
    case 'ArrowRight': return { type: 'next' }
    case '+': case '=': return { type: 'zoomIn' }
    case '-': case '_': return { type: 'zoomOut' }
    case 'f': case 'F': case 'а': case 'А': return { type: 'fit' } // русская раскладка: та же клавиша
    case '?': return { type: 'help' }
    // Привычное по видеоплеерам: K — пауза, запятая и точка — кадр назад и вперёд (пробел занят миганием).
    case 'k': case 'K': case 'л': case 'Л': return { type: 'play' }
    case ',': case 'б': return { type: 'step', dir: -1 }
    case '.': case 'ю': return { type: 'step', dir: 1 }
    default: return null
  }
}

/** Соседний файл: на краю остаёмся на месте (по кругу не крутим — путаница с «первым» и «последним»). */
export function neighborIndex(index: number, count: number, dir: 1 | -1): number {
  return Math.max(0, Math.min(count - 1, index + dir))
}

/** Смахивание пальцем по горизонтали: достаточно длинное и заметно горизонтальное. */
export function swipeDirection(dx: number, dy: number, minDistance = 70): 1 | -1 | null {
  if (Math.abs(dx) < minDistance || Math.abs(dx) < Math.abs(dy) * 1.5) return null
  return dx < 0 ? 1 : -1 // тянешь влево — следующий файл
}
