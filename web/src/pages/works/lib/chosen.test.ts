import { describe, expect, it } from 'vitest'
import type { Pipeline, RunDetail, Step } from '@contract'
import { buildTasks } from '@tasks'
import { worksOf, type Work } from '@/entities/run/lib/works'
import { compareOf, FILES_MAX, nextOf } from './chosen'
import { viewerOf } from './viewer'

const up = { id: 'up', title: 'Апскейл', task: 'upscale', kind: 'image', each: { param: 'image', max: 500 }, params: [{ name: 'image', type: 'image' }] } as unknown as Pipeline
const scene = { id: 'scene', title: 'Сцена', task: 'product-scene', kind: 'image', each: { param: 'seed', max: 8 }, params: [{ name: 'image', type: 'image' }, { name: 'seed', type: 'seed' }] } as unknown as Pipeline
const clip = { id: 'clip', title: 'Видео', task: 'upscale-video', kind: 'video', each: { param: 'video', max: 9 }, params: [{ name: 'video', type: 'video' }] } as unknown as Pipeline
const P = [up, scene, clip].map((p) => ({ ...p, description: 'Описание.' }))
const { tasks } = buildTasks(P, {})
const w = (id: string, over: Partial<Work> = {}) => ({ id, kind: 'image', item: 'cat.png', root: 'outputs', path: `${id}.png`, starred: false, ...over }) as Work

const idsOf = (n: ReturnType<typeof nextOf>) => (typeof n === 'string' ? n : n.map((t) => t.id))

describe('дальше: что сделать с выбранным', () => {
  it('один файл — все задачи, что его берут; несколько — только те, что берут столько', () => {
    expect(idsOf(nextOf([w('a')], tasks, P))).toEqual(['upscale', 'product-scene'])
    expect(idsOf(nextOf([w('a'), w('b')], tasks, P))).toEqual(['upscale'])
    expect(idsOf(nextOf([w('a', { kind: 'video' })], tasks, P))).toEqual(['upscale-video'])
  })
  it('нельзя — говорим почему', () => {
    expect(nextOf([w('a'), w('b', { kind: 'video' })], tasks, P)).toMatch(/одного вида/)
    expect(nextOf([w('a', { kind: 'audio' })], tasks, P)).toMatch(/картинк/)
    expect(nextOf(Array.from({ length: FILES_MAX + 1 }, (_, i) => w(String(i))), tasks, P)).toMatch(/50/)
    expect(nextOf([w('a')], [], P)).toMatch(/нет/)
  })
})

describe('сравнить два', () => {
  it('результаты одного файла — страница этого файла, обе стороны в адресе', () => {
    expect(compareOf([w('r1:1'), w('r2:3')])).toEqual({ to: '/compare/file/cat.png?a=r1%3A1&b=r2%3A3' })
  })
  it('разные файлы, сиды и разный вид — причина словами', () => {
    expect(compareOf([w('a'), w('b', { item: 'dog.png' })])).toMatchObject({ why: expect.stringMatching(/одного файла/) })
    expect(compareOf([w('a', { item: null }), w('b', { item: null })])).toHaveProperty('why')
  })
})

describe('просмотр: файлы текущего фильтра', () => {
  const res = (path: string) => ({ url: `/f/${path}`, path, gpuSeconds: 1, kind: 'image', width: 1, height: 1, seconds: null, bytes: 1 }) as NonNullable<Step['result']>
  const step = (seq: number, item: string, variant: string) => ({ seq, status: 'succeeded', item, variant, result: res(`${seq}.png`), starred: seq === 3, error: null, updatedAt: '2026-12-29T10:00:00Z' }) as Step
  const run = (id: string) => ({ run: { id, pipelineId: 'up', status: 'succeeded', params: {}, vary: { param: 'model', values: ['m', 'n'] }, itemNames: {}, items: [], steps: 4 }, steps: [step(1, 'cat.png', 'm'), step(2, 'cat.png', 'n'), step(3, 'dog.png', 'm'), step(4, 'dog.png', 'n')], events: [] }) as unknown as RunDetail
  const details = [run('r1'), run('r2')]
  const all = worksOf(details, P, () => null)
  it('файл один раз, у него все варианты, оригинал первым', () => {
    const { files } = viewerOf(all[0]!, all, details, P, (n) => `/o/${n}`)
    expect(files.map((x) => x.name)).toEqual(['cat.png', 'dog.png', 'cat.png', 'dog.png'])
    expect(files[0]!.candidates.map((c) => c.id)).toEqual(['orig', 'm', 'n'])
  })
  it('открывается на той работе, по которой нажали, даже если имя файла есть в двух прогонах', () => {
    const w = all.find((x) => x.id === 'r2:2')!
    expect(viewerOf(w, all, details, P, (n) => n).pos).toEqual({ file: 2, cand: 2 })
  })
  it('листаем только то, что в фильтре', () => {
    const starred = all.filter((x) => x.starred)
    const { files, pos } = viewerOf(starred[1]!, starred, details, P, (n) => n)
    expect([files.map((x) => x.name), pos]).toEqual([['dog.png', 'dog.png'], { file: 1, cand: 1 }])
  })
})
