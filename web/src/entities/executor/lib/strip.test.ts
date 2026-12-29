import { describe, expect, it } from 'vitest'
import type { ComfyJob, Executor, GpuStatus, Pipeline, Run } from '@contract'
import { busyOf, cardHelp, controlsOf, deviceName, elapsedText, holdPresets, memoryOf, nextClock, parseClock, stripOf } from './strip'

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
    expect(stripOf(ex({ state: 'external', reason: 'занят не нами' }), NOW).word).toBe('занята не нами')
    expect(stripOf(ex({ state: 'external', reason: 'запущен не нами · пользуюсь, не трогаю' }), NOW).word).toBe('работает')
  })
  it('«работает» — слишком общо: когда известно, занята ли карта, так и говорим', () => {
    expect(stripOf(ex({}), NOW, null, 'none').word).toBe('свободна')
    expect(stripOf(ex({}), NOW, null, 'mine')).toMatchObject({ word: 'считает', pulse: true })
    expect(stripOf(ex({}), NOW, null, 'foreign').word).toBe('занята не нами')
    expect(stripOf(ex({ state: 'external', reason: 'запущен не нами · пользуюсь, не трогаю' }), NOW, null, 'none').word).toBe('свободна')
    // Пауза, сон и поломка важнее того, что в очереди.
    expect(stripOf(ex({ state: 'sleeping' }), NOW, null, 'mine').word).toBe('спит')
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

describe('чем занята карта', () => {
  const run = (status: string, pipelineId = 'up') => ({ status, pipelineId }) as unknown as Run
  const P = [{ id: 'up' }, { id: 'cpu', runner: { kind: 'command', argv: [], ext: 'mp4', card: false } }] as unknown as Pipeline[]
  it('своё задание, чужая задача или ничего', () => {
    const job = (source: ComfyJob['source']): ComfyJob => ({ id: source, source, status: 'running', createdAt: null })
    expect(busyOf([run('running')], P, 1, null)).toBe('mine')
    expect(busyOf([run('queued')], P, 1, [job('чужая')])).toBe('foreign')
    expect(busyOf([run('queued'), run('succeeded')], P, 0, null)).toBe('none')
    // Свой прогон уехал из ленты или убран из «Работ»: чужим его не зовём, а пока не знаем — так и говорим.
    expect(busyOf([], P, 1, [job('sepia')])).toBe('mine')
    expect(busyOf([], P, 1, null)).toBe('some')
    expect(stripOf(ex({}), NOW, null, 'some').word).toBe('работает')
  })
  it('программа без карты идёт, а карта свободна', () => expect(busyOf([run('running', 'cpu')], P, 0, null)).toBe('none'))
})

describe('память карты', () => {
  const gpu = (p: Partial<GpuStatus>): GpuStatus => ({ comfy: 'up', device: null, vramTotalMb: 16384, vramFreeMb: 4096, queueRunning: 0, queuePending: 0, ...p })
  it('одно число на все экраны: сначала замер gate, нет его — ответ ComfyUI', () => {
    expect(memoryOf(ex({ vramUsedMb: 8192, vramTotalMb: 16384 }), gpu({}))).toEqual({ usedMb: 8192, totalMb: 16384, percent: 50 })
    expect(memoryOf(ex({}), gpu({}))).toEqual({ usedMb: 12288, totalMb: 16384, percent: 75 })
    expect(memoryOf(ex({}), gpu({ vramTotalMb: null }))).toBeNull()
    expect(memoryOf(null, null)).toBeNull()
  })
  it('имя карты — без номера устройства и распределителя памяти', () => {
    expect(deviceName('cuda:0 NVIDIA GeForce RTX 5060 Ti : cudaMallocAsync')).toBe('NVIDIA GeForce RTX 5060 Ti')
    expect(deviceName('RTX 5060 Ti')).toBe('RTX 5060 Ti')
    expect(deviceName(null)).toBeNull()
  })
})

describe('что это значит для заданий', () => {
  it('у каждого состояния есть ответ, у поломки — с причиной', () => {
    for (const state of ['ready', 'starting', 'sleeping', 'held', 'external', 'failed', 'offline'] as const) expect(cardHelp(ex({ state, reason: 'причина' }), 'none')).toBeTruthy()
    expect(cardHelp(ex({ state: 'failed', reason: 'ComfyUI не запускается: служба не установлена' }), 'none')).toMatch(/служба не установлена/)
    expect(cardHelp(null, 'none', 'Сервис не отвечает')).toBe('Сервис не отвечает')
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
