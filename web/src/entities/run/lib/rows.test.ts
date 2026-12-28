import { describe, expect, it } from 'vitest'
import type { Pipeline, RunDetail } from '@contract'
import { buildRows, dayTitle, gpuTotal, onlyStarred, secondsLeft, starredCount } from './rows'

const pipeline = {
  id: 'style-edit', title: 'Смена стиля', params: [{ name: 'image', type: 'image' }], each: { param: 'image', max: 9 },
  presets: [{ id: 'anime', label: 'Аниме', values: {} }, { id: 'oil', label: 'Масло', values: {} }],
} as unknown as Pipeline
const res = (u: string) => ({ url: u, path: `p/${u}`, gpuSeconds: 7, kind: 'image' as const, width: 8, height: 8, seconds: null, bytes: 1 })
const detail = {
  run: { id: 'r1', status: 'running', params: {}, itemNames: { 'u-1.png': 'cafe.png' }, createdAt: '2026-12-02T10:00:00' },
  steps: [
    { seq: 1, status: 'succeeded', item: 'u-1.png', variant: 'anime', result: res('a'), starred: true, error: null },
    { seq: 2, status: 'submitted', item: 'u-1.png', variant: 'oil', result: null, starred: false, error: null },
    { seq: 3, status: 'pending', item: 'u-2.png', variant: 'anime', result: null, starred: false, error: null },
  ],
  events: [],
} as unknown as RunDetail

describe('ряды для ленты', () => {
  const rows = buildRows(detail, pipeline, (n) => `/up/${n}`)
  it('по ряду на файл, оригинал первым, человеческое имя', () => {
    expect(rows.map((r) => r.title)).toEqual(['cafe.png', 'u-2.png']) // нет имени — остаётся имя на диске
    expect(rows[0]!.tiles.map((t) => t.label)).toEqual(['оригинал', 'Аниме', 'Масло'])
    expect(rows[0]!.tiles[0]!.url).toBe('/up/u-1.png')
  })
  it('неготовые шаги — заглушки на своих местах', () => {
    expect(rows[0]!.tiles.map((t) => t.state)).toEqual(['ready', 'ready', 'running'])
    expect(rows[0]!.tiles[2]!.url).toBeNull()
    expect(rows[1]!.tiles[1]!.state).toBe('waiting')
  })
  it('путь и секунды карты', () => {
    expect(rows[0]!.tiles[1]!.path).toBe('p/a')
    expect(gpuTotal(detail)).toBe(7)
  })
  it('сиды без файла — один ряд', () => {
    const p = { id: 'product-scene', title: 'Товар в сцене', params: [{ name: 'image', type: 'image' }, { name: 'seed', type: 'seed' }], each: { param: 'seed', max: 8 } } as unknown as Pipeline
    const d = { run: { id: 'r', params: {}, itemNames: {} }, steps: [{ seq: 1, status: 'pending', item: 42, variant: null, result: null }], events: [] } as unknown as RunDetail
    const r = buildRows(d, p, (n) => n)
    expect(r).toHaveLength(1)
    expect(r[0]!.tiles[0]!.label).toBe('сид 42')
  })
  it('шаг 9б: строки текста — один ряд; подпись — сама строка, готовое — звук, неготовое уже ждёт звук', () => {
    const p = { id: 'voice', title: 'Голос', kind: 'audio', params: [{ name: 'text', type: 'text' }], each: { param: 'text', max: 40 } } as unknown as Pipeline
    const wav = { url: '/a/line-1.wav', path: 'line-1.wav', gpuSeconds: 2, kind: 'audio' as const, width: null, height: null, seconds: 0.4, bytes: 6444 }
    const d = { run: { id: 'r', status: 'running', params: {}, itemNames: {} }, steps: [
      { seq: 1, status: 'succeeded', item: 'Раз.', variant: null, result: wav },
      { seq: 2, status: 'pending', item: 'Два слова.', variant: null, result: null },
    ], events: [] } as unknown as RunDetail
    const r = buildRows(d, p, (n) => n)
    expect(r).toHaveLength(1)
    expect(r[0]!.tiles.map((t) => [t.label, t.kind, t.state])).toEqual([['Раз.', 'audio', 'ready'], ['Два слова.', 'audio', 'waiting']])
    expect(r[0]!.tiles[0]!.media?.seconds).toBe(0.4)
  })
  it('шаг 9д: команда клиента — её подпись вместо имени пайплайна; готовая без файла — «выполнено», а не «нет результата»', () => {
    const d = { run: { id: 'r', pipelineId: 'command', status: 'succeeded', params: {}, itemNames: {}, command: { label: 'кадры 1–40', argv: ['/opt/x/render'] } }, steps: [{ seq: 1, status: 'succeeded', item: null, variant: null, result: null }], events: [] } as unknown as RunDetail
    const r = buildRows(d, undefined, (n) => n)
    expect(r[0]!.title).toBe('кадры 1–40')
    expect([r[0]!.tiles[0]!.label, r[0]!.tiles[0]!.state]).toEqual(['render', 'done'])
  })
})

describe('шаг 10: ролик из описания — без файла на входе и без карты', () => {
  const film = { id: 'film', title: 'Ролик из описания', kind: 'video', estSeconds: 300, params: [{ name: 'film', type: 'text', json: true }, { name: 'format', type: 'select', label: 'Формат' }] } as unknown as Pipeline
  const mp4 = { url: '/a/x.mp4', path: 'x.mp4', gpuSeconds: 0, wallSeconds: 120, kind: 'video' as const, width: 1920, height: 1080, seconds: 60, bytes: 9 }
  const d = { run: { id: 'r', status: 'running', params: { film: '{}' }, itemNames: {}, vary: { param: 'format', values: ['16x9', '9x16'] } }, steps: [
    { seq: 1, status: 'succeeded', item: null, variant: '16x9', result: mp4 }, { seq: 2, status: 'submitted', item: null, variant: '9x16', result: null },
  ], events: [] } as unknown as RunDetail
  const tiles = buildRows(d, film, (n) => n)[0]!.tiles
  it('подпись — вариант, а без сравнения «результат»; «сид null» не бывает', () => {
    expect(tiles.map((t) => t.label)).toEqual(['Формат 16x9', 'Формат 9x16'])
    const one = { ...d, run: { ...d.run, vary: null }, steps: [{ ...d.steps[0]!, variant: null }] } as unknown as RunDetail
    expect(buildRows(one, film, (n) => n)[0]!.tiles[0]!.label).toBe('результат')
  })
  it('неготовое ждёт ролик, а не картинку; секунд карты нет вовсе — «0 с» не показываем', () => {
    expect(tiles.map((t) => t.kind)).toEqual(['video', 'video'])
    expect(tiles.map((t) => t.gpuSeconds)).toEqual([null, null])
  })
  it('сколько осталось — по времени программы', () => { expect(secondsLeft(d, film)).toBe(120) })
})

describe('день в ленте', () => {
  const now = new Date('2026-12-02T15:00:00').getTime()
  it('сегодня, вчера, дата', () => {
    expect(dayTitle('2026-12-02T01:00:00', now)).toBe('Сегодня')
    expect(dayTitle('2026-12-01T23:00:00', now)).toBe('Вчера')
    expect(dayTitle('2026-11-20T10:00:00', now)).toMatch(/20 ноября/)
  })
})

describe('законченный прогон и отметки', () => {
  const done = { ...detail, run: { ...detail.run, status: 'succeeded' } } as unknown as RunDetail
  it('шаг без результата в законченном прогоне — «нет результата», а не «ждёт»', () => {
    const rows = buildRows(done, pipeline, (n) => n)
    expect(rows[0]!.tiles.map((t) => t.state)).toEqual(['ready', 'ready', 'noresult'])
    expect(rows[1]!.tiles[1]!.state).toBe('noresult')
  })
  it('упавший шаг остаётся «упало» с причиной', () => {
    const failed = { ...detail, run: { ...detail.run, status: 'failed' }, steps: [{ seq: 1, status: 'failed', item: 'u-1.png', variant: 'anime', result: null, error: 'нет памяти', starred: false }] } as unknown as RunDetail
    const t = buildRows(failed, pipeline, (n) => n)[0]!.tiles[1]!
    expect([t.state, t.error]).toEqual(['failed', 'нет памяти'])
  })
  it('только отмеченные; счёт отмеченных', () => {
    const rows = onlyStarred(buildRows(done, pipeline, (n) => n))
    expect(rows).toHaveLength(1)
    expect(rows[0]!.tiles.map((t) => t.label)).toEqual(['Аниме'])
    expect(starredCount(done)).toBe(1)
  })
  it('сколько ещё считать: оставшиеся × среднее готового', () => {
    expect(secondsLeft(detail, pipeline)).toBe(14) // два неготовых шага по 7 с
  })
})

describe('LoRA в заголовке', () => {
  it('compact: «+ LoRA: имя 0,8»', async () => {
    const { lorasText } = await import('./summary')
    expect(lorasText({ loras: [{ name: 'qwen/anime.safetensors', strength: 0.8 }, { name: 'film.safetensors', strength: 1 }] })).toBe('+ LoRA: anime 0,8, film 1')
    expect(lorasText({ loras: [] })).toBe('')
  })
})
