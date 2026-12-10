// Ролики на подделке: демо-клип из public/demo вместо настоящих mp4 — экран «Ролики» видно и без сервера.
// Фильм-курс с главами — чтобы на подделке было видно и список глав.
import type { VideoCheck, VideoFilm } from '@contract'
import { ApiFail } from './errors'

const at = (hoursAgo: number) => new Date(Date.now() - hoursAgo * 3600_000).toISOString()

const DEMO: VideoFilm[] = [
  { id: 'agent-execution/sepia-video/youtube-16x9', lesson: 'agent-execution/sepia-video', name: 'youtube-16x9', title: 'Воркер упал посреди работы: 21 задача на 20 картинок', format: 'video', width: 1920, height: 1080, seconds: 446.9, bytes: 29_316_291, madeAt: at(4), chapters: [] },
  { id: 'agent-execution/sepia-video/reels-9x16-reel-1', lesson: 'agent-execution/sepia-video', name: 'reels-9x16-reel-1', title: 'Дубль, которого не видно в папке', format: 'reel', width: 1080, height: 1920, seconds: 43.8, bytes: 2_787_592, madeAt: at(4), chapters: [] },
  {
    id: 'agent-execution/film/youtube-16x9', lesson: 'agent-execution/film', name: 'youtube-16x9', title: null, format: 'video', width: 1920, height: 1080, seconds: 3720, bytes: 536_000_000, madeAt: at(9),
    chapters: [
      { title: '01. Автомат прогона и очередь с арендой', start: 0, end: 588.6 },
      { title: '02. Повтор без дубля', start: 588.6, end: 1260.1 },
      { title: '03. Сверка до отправки', start: 1260.1, end: 3720 },
    ],
  },
]

const CHECKS: Record<string, Omit<VideoCheck, 'id' | 'checkedAt'>> = {
  'agent-execution/sepia-video/youtube-16x9': {
    verdict: 'warn', error: null,
    findings: [
      { check: 'формат', verdict: 'ok', detail: '1920×1080, 30 к/с — как в профиле «youtube-16x9»' },
      { check: 'громкость', verdict: 'ok', detail: '-13.4 LUFS' },
      { check: 'пик', verdict: 'warn', detail: '-0.4 dBTP — выше -1: после перекодирования площадкой может хрипеть' },
      { check: 'субтитры', verdict: 'ok', detail: 'есть во всех 12 сценах, слово в слово' },
    ],
  },
  'agent-execution/sepia-video/reels-9x16-reel-1': {
    verdict: 'fail', error: null,
    findings: [
      { check: 'длина', verdict: 'ok', detail: '43.8 с из 180 допустимых' },
      { check: 'безопасная зона', verdict: 'fail', detail: 'сцена 2: текст под кнопками площадки (340 пикселей в правом поле)' },
    ],
  },
  'agent-execution/film/youtube-16x9': { verdict: null, findings: [], error: 'Проверка не знает этот файл: у него нет плана в film/ (так бывает у фильма-курса).' },
}

export function createMockVideos() {
  return {
    listVideos: async (): Promise<VideoFilm[]> => DEMO,
    async videoCheck(id: string): Promise<VideoCheck> {
      const c = CHECKS[id]
      if (!c) throw new ApiFail({ error: 'not_found', message: 'Такого ролика нет в data/video.' })
      await new Promise((r) => setTimeout(r, 600)) // проверка небыстрая: пусть «проверяю…» будет видно
      return { id, checkedAt: new Date().toISOString(), ...c }
    },
    videoUrl: (id: string): string => (DEMO.some((f) => f.id === id) ? '/demo/clip-orig.mp4' : ''),
  }
}
