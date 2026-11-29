import { describe, expect, it } from 'vitest'
import type { Pipeline, Upload } from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import { buildRequest, clampInt, defaultValues, missingFields } from './request'

const up = (name: string): Upload => ({ name, original: name, bytes: 1, url: '' })
const U = upscale as unknown as Pipeline
const S = scene as unknown as Pipeline

describe('форма → запрос', () => {
  it('апскейл: каждая картинка — шаг, модель — в params', () => {
    const r = buildRequest(U, { values: defaultValues(U), uploads: { image: [up('a.png'), up('b.png')] }, seedCount: 1 })
    expect(r.items).toEqual(['a.png', 'b.png'])
    expect(r.params).toEqual({ model: '4x-UltraSharp.pth' })
  })
  it('товар в сцене: картинка одна, а шаги — по сидам подряд', () => {
    const d = { values: { ...defaultValues(S), prompt: 'мрамор', seed: 100 }, uploads: { image: [up('jar.png')] }, seedCount: 3 }
    const r = buildRequest(S, d)
    expect(r.items).toEqual([100, 101, 102])
    expect(r.params).toMatchObject({ image: 'jar.png', prompt: 'мрамор' })
    expect(r.params.seed).toBeUndefined()
  })
  it('число вариантов не больше max пайплайна', () => {
    const r = buildRequest(S, { values: { seed: 1 }, uploads: {}, seedCount: 99 })
    expect(r.items).toHaveLength(8)
  })
  it('называет, чего не хватает', () => {
    expect(missingFields(S, { values: defaultValues(S), uploads: {}, seedCount: 1 })).toEqual(['Фото товара', 'Сцена'])
    expect(missingFields(U, { values: {}, uploads: { image: [up('a.png')] }, seedCount: 1 })).toEqual([])
  })
  it('int зажимается в границы', () => {
    const w = S.params.find((p) => p.name === 'width')!
    expect(clampInt(w, 100)).toBe(512)
    expect(clampInt(w, 9999)).toBe(1536)
    expect(clampInt(w, NaN)).toBe(1024)
  })
})
