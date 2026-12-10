// Чистые расчёты экрана «Ролики»: слова итога проверки, время на плеере, текущая глава, группировка по урокам.
import type { VideoChapter, VideoFilm, VideoVerdict } from '@contract'
import type { Tone } from '@/shared/ui/StateBadge'

/**
 * Итог `video:check` — словом и цветом сразу (docs/ui.md). Жёлтый берём у «останавливается»: другого жёлтого в
 * палитре состояний нет, а новый цвет ради одного экрана — лишний.
 */
export const VERDICT: Record<VideoVerdict, { tone: Tone; label: string; hint: string }> = {
  ok: { tone: 'ok', label: 'можно публиковать', hint: 'Скрипт ничего не нашёл. Глазами остаётся то, чего он не видит: обложка, чужое и личное в кадре, неточности урока.' },
  warn: { tone: 'cancelling', label: 'есть замечания', hint: 'Публиковать можно, но прочитай жёлтые строки: каждая — то, что зритель может заметить.' },
  fail: { tone: 'fail', label: 'не публиковать', hint: 'Есть красное: пока его не исправить, ролик на площадку не идёт.' },
}

/** Одна строка проверки: тот же цвет, слово короче. */
export const FINDING: Record<VideoVerdict, string> = { ok: 'в порядке', warn: 'замечание', fail: 'ошибка' }

/** Что писать заголовком: у фильма-курса плана нет, и одно имя файла `youtube-16x9` ничего не говорит. */
export const displayTitle = (f: VideoFilm) => f.title ?? `${f.lesson.split('/').at(-1)} · ${f.name}`

export const formatLabel = (f: VideoFilm) => (f.format === 'reel' ? 'рилс 9:16' : '16:9')

/** Секунды → «9:48» или «1:02:05» — так пишут время на плеере и главы YouTube. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = String(s % 60).padStart(2, '0')
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`
}

/** Номер главы, в которой сейчас плеер; −1 — глав нет. После конца последней — последняя. */
export function chapterAt(chapters: VideoChapter[], time: number): number {
  let at = chapters.length ? 0 : -1
  chapters.forEach((c, i) => { if (time >= c.start) at = i })
  return at
}

/** Ролики по урокам: урок со свежим рендером — выше; внутри урока сначала длинный 16:9, потом рилсы по имени. */
export function groupByLesson(films: VideoFilm[]): Array<{ lesson: string; films: VideoFilm[] }> {
  const groups = new Map<string, VideoFilm[]>()
  for (const f of [...films].sort((a, b) => b.madeAt.localeCompare(a.madeAt))) groups.set(f.lesson, [...(groups.get(f.lesson) ?? []), f])
  return [...groups].map(([lesson, list]) => ({
    lesson,
    films: list.sort((a, b) => (a.format === b.format ? a.name.localeCompare(b.name) : a.format === 'video' ? -1 : 1)),
  }))
}
