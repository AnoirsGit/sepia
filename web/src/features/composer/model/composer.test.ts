import { describe, expect, it } from 'vitest'
import type { Pipeline, Run, Upload } from '@contract'
import styleEdit from '@pipelines/style-edit/pipeline.json'
import upscale from '@pipelines/upscale/pipeline.json'
import video from '@pipelines/upscale-video/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import { repeatPath } from '@/entities/pipeline/lib/media'
import { accepts, draftFromRun, emptyDraft, needsStyle, pickedStyles, requestOf, withUploads } from './composer'
import { selectPreset, setPresetVary } from '@/features/new-run/model/request'

const S = styleEdit as unknown as Pipeline
const U = upscale as unknown as Pipeline
const V = video as unknown as Pipeline
const P = scene as unknown as Pipeline
const F = film as unknown as Pipeline
const up = (name: string, kind: 'image' | 'video' = 'image'): Upload => ({ name, original: name, bytes: 1, url: '', kind, width: null, height: null, seconds: null })

describe('полоса постановки', () => {
  it('какие пайплайны подходят к файлам', () => {
    expect(accepts(U, 'image', 5)).toBe(true)
    expect(accepts(S, 'image', 3)).toBe(true)
    expect(accepts(V, 'image', 1)).toBe(false)
    expect(accepts(V, 'video', 2)).toBe(true)
    expect(accepts(P, 'image', 1)).toBe(true) // одна картинка, шаги по сидам
    expect(accepts(P, 'image', 3)).toBe(false) // три картинки в «Товар в сцене» не лезут
  })
  it('файлы идут в параметр «по файлам»; стиль обязателен, пока не выбран', () => {
    const d = withUploads(S, emptyDraft(S), [up('a.png'), up('b.png')])
    expect(d.uploads.image).toHaveLength(2)
    expect(needsStyle(S, d)).toBe(true)
    expect(needsStyle(U, emptyDraft(U))).toBe(false)
  })
  it('два стиля — сравнение, один — обычный набор', () => {
    const d = withUploads(S, emptyDraft(S), [up('a.png'), up('b.png'), up('c.png')])
    const two = setPresetVary(d, ['anime', 'oil'])
    expect(pickedStyles(two)).toEqual(['anime', 'oil'])
    expect(requestOf(S, two).vary).toEqual({ param: 'preset', values: ['anime', 'oil'] })
    expect(requestOf(S, two).items).toHaveLength(3)
    const one = selectPreset(S, d, 'anime')
    expect(requestOf(S, one).params.preset).toBe('anime')
    expect(requestOf(S, one).vary).toBeUndefined()
  })
  it('«повторить»: файлы под человеческими именами и прежние настройки', () => {
    const run = { pipelineId: 'style-edit', items: ['u1.png'], itemNames: { 'u1.png': 'cafe.png' }, params: { preset: 'oil' }, vary: null, save: { dir: 'клиент' } } as unknown as Run
    const { draft, uploads } = draftFromRun(S, run, (n) => `/up/${n}`)
    expect(uploads[0]).toMatchObject({ name: 'u1.png', original: 'cafe.png', url: '/up/u1.png' })
    expect(draft.preset).toBe('oil')
    expect(draft.save.dir).toBe('клиент')
    const withVary = draftFromRun(S, { ...run, params: {}, vary: { param: 'preset', values: ['anime', 'oil'] } } as unknown as Run)
    expect(pickedStyles(withVary.draft)).toEqual(['anime', 'oil'])
  })
})

describe('шаг 10: пайплайн без файла на входе', () => {
  it('в полосе его нет — она начинается с файлов; «повторить» ведёт в подробную форму', () => {
    expect(accepts(F, 'video', 1)).toBe(false)
    expect(repeatPath(F, 'r1')).toBe('/new?repeat=r1')
    expect(repeatPath(U, 'r1')).toBe('/?repeat=r1')
    expect(repeatPath(undefined, 'r1')).toBe('/?repeat=r1') // каталог ещё не пришёл
  })
  it('черновик из прогона: описание, качество и сравнение форматов — те же', () => {
    const run = { pipelineId: 'film', items: [], params: { film: '{"film":1}', quality: 'draft' }, vary: { param: 'format', values: ['16x9', '9x16'] } } as unknown as Run
    const { draft, uploads } = draftFromRun(F, run)
    expect(uploads).toEqual([])
    expect(requestOf(F, draft)).toEqual({ pipelineId: 'film', params: { film: '{"film":1}', quality: 'draft' }, vary: { param: 'format', values: ['16x9', '9x16'] } })
  })
})

describe('свой текст вместо стиля', () => {
  it('поправил подсказку — запускать можно без выбранного стиля', () => {
    const d = withUploads(S, emptyDraft(S), [up('a.png')])
    expect(needsStyle(S, d)).toBe(true)
    expect(needsStyle(S, { ...d, values: { ...d.values, prompt: 'Make it blue' } })).toBe(false)
  })
})
