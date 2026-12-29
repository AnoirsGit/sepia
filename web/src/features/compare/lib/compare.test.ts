import { describe, expect, it } from 'vitest'
import type { Pipeline, RunDetail } from '@contract'
import { clampPan, clampZoom, fitScale, gridColumns, panBy, percentOf, referenceSize, viewAt100, wipeFraction, zoomAt, zoomFor100, FIT } from './view'
import { clampTime, needsSeek, stepTime, timecode } from './video'
import { buildFiles, buildFileResults, defaultSides, sidesFrom, variantLabel, variantsOf } from './files'
import { parseStars, toggleStar } from './stars'
import { keyAction, neighborIndex, swipeDirection } from './keys'

const box = { w: 800, h: 600 }
const img = { w: 3072, h: 3072 }

describe('масштаб и сдвиг', () => {
  it('по размеру — целиком в области', () => {
    expect(fitScale(box, img)).toBeCloseTo(600 / 3072)
  })
  it('100% — пиксель в пиксель', () => {
    const v = viewAt100(FIT, box, img)
    expect(percentOf(v, box, img)).toBe(100)
    expect(zoomFor100(box, img)).toBeCloseTo(3072 / 600)
  })
  it('сдвиг не выпускает картинку за край и в «по размеру» стоит по центру', () => {
    expect(clampPan({ zoom: 1, x: 500, y: -500 }, box, img)).toMatchObject({ zoom: 1, x: 0 }) // y: по высоте влезает впритык, по ширине — с полями
    const z = viewAt100(FIT, box, img)
    const far = panBy(z, 99999, -99999, box, img)
    expect(far.x).toBeCloseTo((3072 - 800) / 2)
    expect(far.y).toBeCloseTo(-(3072 - 600) / 2)
  })
  it('зум колесом держит точку под курсором на месте', () => {
    const start = viewAt100(FIT, box, img)
    const a = { x: 100, y: 50 }
    const v = zoomAt(start, 1.5, a, box, img)
    const s0 = fitScale(box, img) * start.zoom
    const s1 = fitScale(box, img) * v.zoom
    // точка контента под курсором до и после — та же
    expect((a.x - v.x) / s1).toBeCloseTo((a.x - start.x) / s0)
    expect((a.y - v.y) / s1).toBeCloseTo((a.y - start.y) / s0)
  })
  it('зум зажат между «по размеру» и верхней границей', () => {
    expect(clampZoom(0.1, box, img)).toBe(1)
    expect(clampZoom(1e6, box, img)).toBeLessThan(1e6)
  })
  it('опорный размер — больший по площади, без данных — 1×1', () => {
    expect(referenceSize({ w: 768, h: 768 }, { w: 3072, h: 3072 })).toEqual({ w: 3072, h: 3072 })
    expect(referenceSize(null, null)).toEqual({ w: 1, h: 1 })
  })
  it('шторка: доля ширины зажата в 0…1', () => {
    expect(wipeFraction(150, 100, 200)).toBe(0.25)
    expect(wipeFraction(0, 100, 200)).toBe(0)
    expect(wipeFraction(900, 100, 200)).toBe(1)
  })
  it('колонки сетки', () => {
    expect(gridColumns(5, 1000)).toBe(3)
    expect(gridColumns(5, 300)).toBe(1)
    expect(gridColumns(2, 1000)).toBe(2)
  })
})

describe('видео', () => {
  it('перематываем только при заметном рассинхроне', () => {
    expect(needsSeek(1, 1.05)).toBe(false)
    expect(needsSeek(1, 1.3)).toBe(true)
  })
  it('шаг по кадру не выходит за границы', () => {
    expect(stepTime(0, -1, 3)).toBe(0)
    expect(stepTime(2.99, 1, 3)).toBe(3)
    expect(stepTime(1, 1, 3, 25)).toBeCloseTo(1.04)
    expect(clampTime(5, 3)).toBe(3)
  })
  it('таймкод', () => expect(timecode(65.5)).toBe('1:05.50'))
})

describe('прогон → файлы для сравнения', () => {
  const pipeline = {
    id: 'upscale', params: [{ name: 'image', type: 'image' }], each: { param: 'image', max: 500 },
  } as unknown as Pipeline
  const res = (url: string, sec: number) => ({ url, seconds: sec, kind: 'image' as const, width: 768, height: 768, bytes: 1000 })
  const detail = {
    run: {}, events: [],
    steps: [
      { seq: 1, status: 'succeeded', item: 'a.png', variant: '4x-UltraSharp.pth', result: res('/a1', 8) },
      { seq: 2, status: 'succeeded', item: 'a.png', variant: '4xLSDIR.pth', result: res('/a2', 7) },
      { seq: 3, status: 'pending', item: 'b.png', variant: '4x-UltraSharp.pth', result: null },
    ],
  } as unknown as RunDetail
  it('оригинал первым, дальше готовые варианты; файл без готовых шагов не попадает', () => {
    const files = buildFiles(detail, pipeline, (n) => `/up/${n}`)
    expect(files).toHaveLength(1)
    expect(files[0]!.candidates.map((c) => c.label)).toEqual(['Оригинал', '×4, резкий', '×4, фото'])
    expect(files[0]!.candidates[0]!.url).toBe('/up/a.png')
    expect(variantsOf(files[0]!)).toHaveLength(2)
    expect(defaultSides(files[0]!)).toEqual({ a: 'orig', b: '4x-UltraSharp.pth' })
  })
  it('подписи вариантов', () => {
    expect(variantLabel('4x-UltraSharp.pth')).toBe('×4, резкий')
    expect(variantLabel(42)).toBe('сид 42')
  })
})

describe('звёзды', () => {
  it('одна на файл: на другом варианте переносится, на том же — снимается', () => {
    let s = toggleStar({}, 'a.png', 'x')
    expect(s).toEqual({ 'a.png': 'x' })
    s = toggleStar(s, 'a.png', 'y')
    expect(s).toEqual({ 'a.png': 'y' })
    expect(toggleStar(s, 'a.png', 'y')).toEqual({})
  })
  it('битое хранилище не роняет', () => {
    expect(parseStars('{oops')).toEqual({})
    expect(parseStars('[1]')).toEqual({})
    expect(parseStars('{"a":"x","b":3}')).toEqual({ a: 'x' })
  })
})

describe('клавиши и жесты', () => {
  it('клавиши из спецификации', () => {
    expect(keyAction({ key: '3' })).toEqual({ type: 'variant', index: 2 })
    expect(keyAction({ key: '0' })).toEqual({ type: 'original' })
    expect(keyAction({ key: ' ' })).toEqual({ type: 'blink' })
    expect(keyAction({ key: 'F' })).toEqual({ type: 'fit' })
    expect(keyAction({ key: 'а' })).toEqual({ type: 'fit' })
    expect(keyAction({ key: 'ArrowRight' })).toEqual({ type: 'next' })
    expect(keyAction({ key: '3', ctrlKey: true })).toBeNull()
  })
  it('соседний файл упирается в край', () => {
    expect(neighborIndex(0, 3, -1)).toBe(0)
    expect(neighborIndex(2, 3, 1)).toBe(2)
    expect(neighborIndex(1, 3, 1)).toBe(2)
  })
  it('смахивание: только длинное и горизонтальное', () => {
    expect(swipeDirection(-120, 10)).toBe(1)
    expect(swipeDirection(120, 10)).toBe(-1)
    expect(swipeDirection(-30, 0)).toBeNull()
    expect(swipeDirection(-100, 90)).toBeNull()
  })
})

describe('по файлу: результаты из разных прогонов', () => {
  const res = (url: string) => ({ url, path: 'x', gpuSeconds: 5, kind: 'video' as const, width: 640, height: 360, seconds: 3, bytes: 1, fps: 24 })
  const row = (runId: string, pipelineId: string, params: Record<string, string>, variant: string | null, createdAt: string) => ({
    run: { id: runId, pipelineId, params, createdAt },
    step: { seq: 1, status: 'succeeded', variant, item: 'clip.mp4', result: res(`/${runId}`) },
  })
  const pipelines = [{ id: 'upscale-video', title: 'Апскейл видео' }] as unknown as Pipeline[]
  it('подпись «пайплайн · модель · дата», оригинал первым, у каждого варианта своя звезда', () => {
    const f = buildFileResults('clip.mp4', [
      row('r1', 'upscale-video', {}, 'RealESRGAN_x2plus.pth', '2026-11-30T10:05:00'),
      row('r2', 'upscale-video', { model: '4x_NMKD-Siax_200k.pth' }, null, '2026-11-29T09:00:00'),
    ] as never, pipelines, (n) => `/up/${n}`)!
    expect(f.candidates.map((c) => c.label)).toEqual(['Оригинал', 'Апскейл видео · ×2, быстрый · 30.11 10:05', 'Апскейл видео · ×4, мягкий · 29.11 09:00'])
    expect(new Set(f.candidates.map((c) => c.id)).size).toBe(3)
    expect(f.candidates[0]!.url).toBe('/up/clip.mp4')
  })
  it('для стилей — подпись набора, а не ключ', () => {
    const pl = [{ id: 'style-edit', title: 'Смена стиля', presets: [{ id: 'watercolor', label: 'Акварель', values: {} }] }] as unknown as Pipeline[]
    expect(variantLabel('watercolor', pl[0]!.presets)).toBe('Акварель')
    expect(variantLabel('unknown', pl[0]!.presets)).toBe('unknown')
    const f = buildFileResults('p.png', [row('r1', 'style-edit', {}, 'watercolor', '2026-11-30T10:05:00')] as never, pl, (n) => n)!
    expect(f.candidates[1]!.label).toBe('Смена стиля · Акварель · 30.11 10:05')
  })
  it('нет готовых результатов — нет и файла', () => {
    expect(buildFileResults('x', [], pipelines, (n) => n)).toBeNull()
  })
  it('стороны из адреса: обе есть — берём, хоть одной нет — решает умолчание', () => {
    const f = { name: 'x', title: 'x', candidates: [{ id: 'orig' }, { id: 'r1:1' }, { id: 'r2:3' }] } as never
    expect(sidesFrom(f, 'r1:1', 'r2:3')).toEqual({ a: 'r1:1', b: 'r2:3' })
    expect(sidesFrom(f, 'r1:1', 'r9:1')).toBeNull()
    expect(sidesFrom(f, null, 'r2:3')).toBeNull()
  })
})
