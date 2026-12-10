import { describe, expect, it } from 'vitest'
import type { VideoFilm } from '@contract'
import { chapterAt, clock, displayTitle, formatLabel, groupByLesson, VERDICT } from './films'

const film = (over: Partial<VideoFilm>): VideoFilm => ({
  id: 'k/u/youtube-16x9', lesson: 'k/u', name: 'youtube-16x9', title: null, format: 'video', width: 1920, height: 1080,
  seconds: 447, bytes: 1, madeAt: '2026-12-10T04:03:00Z', chapters: [], ...over,
})

describe('ролики', () => {
  it('итог проверки — слово и цвет: зелёное, жёлтое, красное', () => {
    expect(VERDICT.ok).toMatchObject({ tone: 'ok', label: 'можно публиковать' })
    expect(VERDICT.warn).toMatchObject({ tone: 'cancelling', label: 'есть замечания' })
    expect(VERDICT.fail).toMatchObject({ tone: 'fail', label: 'не публиковать' })
  })

  it('название — из плана; без плана — папка урока и имя файла, а не одно «youtube-16x9»', () => {
    expect(displayTitle(film({ title: 'Воркер упал' }))).toBe('Воркер упал')
    expect(displayTitle(film({ lesson: 'agent-execution/film-agent-execution' }))).toBe('film-agent-execution · youtube-16x9')
  })

  it('профиль словами: 16:9 и рилс', () => {
    expect(formatLabel(film({}))).toBe('16:9')
    expect(formatLabel(film({ format: 'reel' }))).toBe('рилс 9:16')
  })

  it('время на плеере — часы:минуты:секунды, как в главах YouTube', () => {
    expect(clock(5)).toBe('0:05')
    expect(clock(588.6)).toBe('9:48')
    expect(clock(3725)).toBe('1:02:05')
  })

  it('текущая глава — та, в которую попадает время', () => {
    const chapters = [{ title: 'a', start: 0, end: 10 }, { title: 'b', start: 10, end: 20 }]
    expect(chapterAt(chapters, 0)).toBe(0)
    expect(chapterAt(chapters, 10)).toBe(1)
    expect(chapterAt(chapters, 25)).toBe(1)
    expect(chapterAt([], 3)).toBe(-1)
  })

  it('уроки по порядку свежести, внутри — 16:9 перед рилсами', () => {
    const groups = groupByLesson([
      film({ id: 'k/u/reels-9x16-reel-1', name: 'reels-9x16-reel-1', format: 'reel', madeAt: '2026-12-10T05:00:00Z' }),
      film({ id: 'k/v/youtube-16x9', lesson: 'k/v', madeAt: '2026-12-09T00:00:00Z' }),
      film({}),
    ])
    expect(groups.map((g) => g.lesson)).toEqual(['k/u', 'k/v'])
    expect(groups[0]!.films.map((f) => f.format)).toEqual(['video', 'reel'])
  })
})
