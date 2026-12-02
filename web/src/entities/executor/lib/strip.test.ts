import { describe, expect, it } from 'vitest'
import type { Executor } from '@contract'
import { controlsOf, elapsedText, holdPresets, nextClock, parseClock, stripOf } from './strip'

const ex = (p: Partial<Executor>): Executor => ({
  name: 'pc', state: 'ready', reason: '', since: '2026-12-02T12:00:00Z', comfyOwned: true, vramUsedMb: null, vramTotalMb: null,
  desired: 'auto', holdUntil: null, heartbeatAt: '2026-12-02T12:00:00Z', ...p,
})
const NOW = Date.parse('2026-12-02T12:00:23Z')

describe('полоса состояния', () => {
  it('спит: слово и причина', () => {
    const s = stripOf(ex({ state: 'sleeping', reason: 'подниму, когда будет работа' }), NOW)
    expect(s.line).toBe('спит · подниму, когда будет работа')
  })
  it('запускается: счёт секунд идёт от since и мигает', () => {
    const s = stripOf(ex({ state: 'starting', reason: 'запускается…' }), NOW)
    expect(s.word).toBe('запускается… 0:23')
    expect(s.pulse).toBe(true)
  })
  it('пауза: время берётся из holdUntil, причина — без повтора «пауза до»', () => {
    const iso = new Date(2026, 11, 3, 3, 0).toISOString()
    const s = stripOf(ex({ state: 'held', holdUntil: iso, reason: 'пауза до 03:00 · доделываю шаг' }), NOW)
    expect(s.word).toBe('пауза до 03:00')
    expect(s.detail).toBe('доделываю шаг')
  })
  it('чужой ComfyUI: «занят не нами», когда там идёт чужая работа', () => {
    expect(stripOf(ex({ state: 'external', reason: 'занят не нами' }), NOW).word).toBe('занят не нами')
    expect(stripOf(ex({ state: 'external', reason: 'запущен не нами · пользуюсь, не трогаю' }), NOW).word).toBe('работает')
  })
  it('не запускается и не в сети несут причину', () => {
    expect(stripOf(ex({ state: 'failed', reason: 'некому запустить ComfyUI: служба sepia-comfy не установлена (ops/install.sh)' }), NOW).detail).toMatch(/не установлена/)
    expect(stripOf(ex({ state: 'offline', reason: 'sepia-gate молчит' }), NOW).word).toBe('не в сети')
  })
  it('работает: память карты, если известна', () => {
    expect(stripOf(ex({ vramUsedMb: 9728, vramTotalMb: 16384 }), NOW).detail).toBe('память 9,5 из 16,0 ГБ')
  })
  it('нет данных: либо проверяем, либо нет связи', () => {
    expect(stripOf(null, NOW).word).toBe('проверяю карту…')
    expect(stripOf(null, NOW, 'Сервис не отвечает').word).toBe('нет связи')
  })
  it('секунды: «0:23» и минуты', () => {
    expect(elapsedText('2026-12-02T12:00:00Z', NOW)).toBe('0:23')
    expect(elapsedText('2026-12-02T11:47:55Z', NOW)).toBe('12:28')
    expect(elapsedText(null, NOW)).toBe('0:00')
  })
})

describe('кнопки', () => {
  it('«Запустить» — только когда ComfyUI спит или не поднялся; при паузе — только «снять»', () => {
    expect(controlsOf(ex({ state: 'sleeping' }))).toEqual({ start: true, hold: true, release: false })
    expect(controlsOf(ex({ state: 'failed' })).start).toBe(true)
    expect(controlsOf(ex({ state: 'ready' }))).toEqual({ start: false, hold: true, release: false })
    expect(controlsOf(ex({ state: 'held' }))).toEqual({ start: false, hold: false, release: true })
  })
  it('gate молчит или данных нет — кнопок нет: исполнить их некому', () => {
    expect(controlsOf(ex({ state: 'offline' }))).toEqual({ start: false, hold: false, release: false })
    expect(controlsOf(null).hold).toBe(false)
  })
})

describe('«Играю до …»', () => {
  const now = new Date(2026, 11, 2, 22, 30)
  it('пресеты: час, три часа, до девяти утра следующего дня', () => {
    const p = holdPresets(now)
    expect(p.map((x) => x.label)).toEqual(['1 час', '3 часа', 'до утра (09:00)'])
    expect(p[0]!.until.getTime() - now.getTime()).toBe(3600_000)
    expect(p[2]!.until).toEqual(new Date(2026, 11, 3, 9, 0))
  })
  it('до утра ночью — сегодняшние 09:00', () => {
    expect(holdPresets(new Date(2026, 11, 3, 2, 0))[2]!.until).toEqual(new Date(2026, 11, 3, 9, 0))
  })
  it('своё время: ближайшее такое, уже прошедшее — завтра', () => {
    expect(parseClock('23:30', now)).toEqual(new Date(2026, 11, 2, 23, 30))
    expect(parseClock('3.00', now)).toEqual(new Date(2026, 11, 3, 3, 0))
    expect(nextClock(now, 22, 30)).toEqual(new Date(2026, 11, 3, 22, 30)) // ровно сейчас — уже не «до»
  })
  it('мусор вместо времени — null', () => {
    for (const bad of ['', 'завтра', '25:00', '12:60', '7']) expect(parseClock(bad, now)).toBeNull()
  })
})
