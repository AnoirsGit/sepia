// Навигация просмотра на весь экран: чистые функции, без DOM.
// Модель: список файлов, у каждого — варианты (оригинал первым). Позиция — (файл, вариант).

export interface LbPos { file: number; cand: number }
export type LbKey = 'left' | 'right' | 'up' | 'down'

/** Что нужно просмотру от файла: только список вариантов с id. */
export interface NavFile { candidates: Array<{ id: string }> }

/**
 * ← → — соседний вариант того же файла; ↑ ↓ — соседний файл. На краю остаёмся на месте (по кругу не крутим).
 * При переходе к другому файлу остаёмся на варианте с тем же id (тот же стиль или модель), если он там есть:
 * так листаешь «акварель» по всем файлам подряд.
 */
export function move(pos: LbPos, files: NavFile[], key: LbKey): LbPos {
  if (!files.length) return pos
  const f = files[pos.file]
  if (!f) return { file: 0, cand: 0 }
  if (key === 'left' || key === 'right') {
    const cand = Math.max(0, Math.min(f.candidates.length - 1, pos.cand + (key === 'right' ? 1 : -1)))
    return { file: pos.file, cand }
  }
  const file = Math.max(0, Math.min(files.length - 1, pos.file + (key === 'down' ? 1 : -1)))
  if (file === pos.file) return pos
  const id = f.candidates[pos.cand]?.id
  const next = files[file]!
  const same = next.candidates.findIndex((c) => c.id === id)
  return { file, cand: same >= 0 ? same : Math.min(pos.cand, next.candidates.length - 1) }
}

export function keyOf(key: string): LbKey | null {
  switch (key) {
    case 'ArrowLeft': return 'left'
    case 'ArrowRight': return 'right'
    case 'ArrowUp': return 'up'
    case 'ArrowDown': return 'down'
    default: return null
  }
}

/** Смахивание пальцем: тянешь влево — следующий вариант, вверх — следующий файл. Нужна заметная длина и явная ось. */
export function swipeKey(dx: number, dy: number, min = 60): LbKey | null {
  const ax = Math.abs(dx)
  const ay = Math.abs(dy)
  if (Math.max(ax, ay) < min) return null
  if (ax >= ay * 1.5) return dx < 0 ? 'right' : 'left'
  if (ay >= ax * 1.5) return dy < 0 ? 'down' : 'up'
  return null
}

/** Положение шторки: доля ширины (0…1) по координате указателя. */
export function fraction(clientX: number, left: number, width: number): number {
  if (width <= 0) return 0.5
  return Math.max(0, Math.min(1, (clientX - left) / width))
}

/** Имя для «Скачать»: имя файла из пути результата; у оригинала — имя, как оно называлось у человека. */
export function downloadName(path: string | null | undefined, title: string, url: string): string {
  if (path) return path.split('/').pop() || title
  const ext = /\.[a-z0-9]{2,5}(?=$|\?)/i.exec(url)?.[0] ?? ''
  return /\.[a-z0-9]{2,5}$/i.test(title) ? title : title + ext
}
