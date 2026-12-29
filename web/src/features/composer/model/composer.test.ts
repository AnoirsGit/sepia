import { describe, expect, it } from 'vitest'
import type { Pipeline, Run, Step, Upload } from '@contract'
import styleEdit from '@pipelines/style-edit/pipeline.json'
import upscale from '@pipelines/upscale/pipeline.json'
import video from '@pipelines/upscale-video/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import banner from '@pipelines/brand-banner/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import { accepts, repeatPath } from '@/entities/pipeline/lib/media'
import { chooseStyles, draftFromRun, emptyDraft, needsStyle, partOfRun, pickedStyles, requestOf, withUploads } from './composer'
import { editValue, selectPreset, setPresetVary } from '@/features/new-run/model/request'

const S = styleEdit as unknown as Pipeline
const U = upscale as unknown as Pipeline
const V = video as unknown as Pipeline
const P = scene as unknown as Pipeline
const F = film as unknown as Pipeline
const up = (name: string, kind: 'image' | 'video' = 'image'): Upload => ({ name, original: name, bytes: 1, url: '', kind, width: null, height: null, seconds: null })

describe('черновик задания', () => {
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
  it('снятый стиль уходит вместе со своими словами, а правка человека остаётся', () => {
    const d = withUploads(S, emptyDraft(S), [up('a.png')])
    const base = d.values.prompt
    const one = chooseStyles(S, d, ['anime'])
    expect(one.values.prompt).not.toBe(base)
    const off = chooseStyles(S, one, [])
    expect(off.values.prompt).toBe(base)
    expect(needsStyle(S, off)).toBe(true) // кнопка снова просит стиль, а не запускает снятый
    // Через сравнение — то же: сняли оба, и слова первого не остались.
    expect(chooseStyles(S, chooseStyles(S, one, ['anime', 'oil']), []).values.prompt).toBe(base)
    const own = editValue(S, one, 'prompt', 'мой текст')
    expect(chooseStyles(S, own, []).values.prompt).toBe('мой текст')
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

describe('повторить часть прогона', () => {
  const step = (seq: number, item: string, variant: string, status = 'succeeded') => ({ seq, item, variant, status }) as unknown as Step
  const run = { pipelineId: 'style-edit', items: ['a', 'b'], itemNames: {}, params: { denoise: 1 }, vary: { param: 'preset', values: ['anime', 'oil', 'photo'] } } as unknown as Run
  const steps = [step(1, 'a', 'anime'), step(2, 'a', 'oil'), step(3, 'a', 'photo'), step(4, 'b', 'anime', 'failed'), step(5, 'b', 'oil'), step(6, 'b', 'photo', 'unknown')]
  it('одна картинка — её файл и её стиль, а не все восемь', () => {
    const one = partOfRun(run, steps, 2)
    expect(one).toMatchObject({ items: ['a'], vary: null, params: { denoise: 1, preset: 'oil' } })
    expect(draftFromRun(S, one).draft.preset).toBe('oil')
  })
  it('неудавшееся — без того, что уже готово', () => {
    expect(partOfRun(run, steps, 'failed')).toMatchObject({ items: ['b'], vary: { param: 'preset', values: ['anime', 'photo'] } })
  })
  it('сравнения не было — меняются только файлы; шага нет — прогон как был', () => {
    const plain = { ...run, vary: null } as Run
    expect(partOfRun(plain, [{ ...step(1, 'b', ''), variant: null } as Step], 1)).toMatchObject({ items: ['b'], vary: null, params: { denoise: 1 } })
    expect(partOfRun(run, steps, 99)).toBe(run)
  })
})

describe('файлы по полям', () => {
  const B = banner as unknown as Pipeline
  it('у «Баннера» три поля: каждому свой файл, а не один и тот же', () => {
    const names = (n: number) => { const d = withUploads(B, emptyDraft(B), ['a', 'b', 'c'].slice(0, n).map((x) => up(x))); return ['image1', 'image2', 'image3'].map((k) => d.uploads[k]?.[0]?.name) }
    expect(names(3)).toEqual(['a', 'b', 'c'])
    expect(names(2)).toEqual(['a', 'b', 'a']) // все поля обязательные: чего нет — повтор первого
    expect(accepts(B, 'image', 3)).toBe(true)
    expect(accepts(B, 'image', 4)).toBe(false)
  })
  it('«повторить» возвращает файлы и из отдельных полей, и число сидов', () => {
    const run = { pipelineId: 'brand-banner', items: [42, 43, 44], itemNames: { a: 'духи.png' }, params: { image1: 'a', image2: 'b', image3: 'a', prompt: 'стол' }, vary: null } as unknown as Run
    const { draft, uploads } = draftFromRun(B, run)
    expect(uploads.map((u) => u.original)).toEqual(['духи.png', 'b'])
    expect(draft.values).toMatchObject({ prompt: 'стол', seed: 42 })
    expect(draft.seedCount).toBe(3)
  })
})

describe('шаг — строка текста (шаг 9б)', () => {
  const L = { id: 'voice', title: 'Строки → звук', kind: 'audio', params: [{ name: 'text', type: 'text', label: 'Строки', required: true }], each: { param: 'text', max: 200 } } as unknown as Pipeline
  it('каждая непустая строка поля — свой шаг, и «повторить» возвращает их в поле', () => {
    const d = { ...emptyDraft(L), values: { text: 'Привет.\n\n  Пока.  ' } }
    expect(requestOf(L, d)).toMatchObject({ params: {}, items: ['Привет.', 'Пока.'] })
    const run = { pipelineId: 'voice', items: ['Привет.', 'Пока.'], params: {}, vary: null } as unknown as Run
    expect(draftFromRun(L, run).draft.values.text).toBe('Привет.\nПока.')
  })
})

describe('шаг 10: пайплайн без файла на входе', () => {
  it('файлов не берёт; «повторить» ведёт туда же, куда и у всех', () => {
    expect(accepts(F, 'video', 1)).toBe(false)
    expect(repeatPath('r1')).toBe('/?repeat=r1')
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
