import { describe, expect, it } from 'vitest'
import type { Pipeline, RunDetail, Step } from '@contract'
import { coversOf, styleKey } from './covers'

const p = { id: 'style', task: 'restyle', kind: 'image', params: [{ name: 'image', type: 'image' }], each: { param: 'image', max: 9 } } as unknown as Pipeline
const step = (seq: number, over: Partial<Step> = {}): Step => ({
  seq, status: 'succeeded', item: 'a.png', variant: null, starred: false, result: { url: `/r${seq}`, path: `r${seq}.png`, gpuSeconds: 1, kind: 'image', width: 1, height: 1, seconds: null, bytes: 1 }, ...over,
}) as Step
const run = (id: string, steps: Step[], over: object = {}) => ({ run: { id, pipelineId: 'style', params: {}, vary: null, ...over }, steps, events: [] }) as unknown as RunDetail
const urls = { original: (n: string) => `/o/${n}`, result: (r: { url: string }) => r.url }

describe('обложки из своих прогонов', () => {
  it('свежий результат, рядом его оригинал', () => {
    const c = coversOf([run('2', [step(1)]), run('1', [step(2)])], [p], urls)
    expect(c.tasks.restyle).toMatchObject({ before: '/o/a.png', after: '/r1' })
  })
  it('отмеченный лучше свежего', () => {
    const c = coversOf([run('2', [step(1)]), run('1', [step(2, { starred: true })])], [p], urls)
    expect(c.tasks.restyle!.after).toBe('/r2')
  })
  it('стиль — из сравнения стилей и из одиночного прогона', () => {
    const c = coversOf([run('2', [step(1, { variant: 'oil' }), step(2, { variant: 'anime' })], { vary: { param: 'preset', values: ['oil', 'anime'] } }), run('1', [step(3)], { params: { preset: 'photo' } })], [p], urls)
    expect(Object.keys(c.styles).sort()).toEqual([styleKey('style', 'anime'), styleKey('style', 'oil'), styleKey('style', 'photo')])
  })
  it('упавшее, звук и чужой пайплайн обложкой не становятся', () => {
    const sound = step(2); sound.result = { ...sound.result!, kind: 'audio' }
    expect(coversOf([run('1', [step(1, { status: 'failed', result: null }), sound]), run('0', [step(3)], { pipelineId: 'gone' })], [p], urls)).toEqual({ tasks: {}, styles: {} })
  })
})
