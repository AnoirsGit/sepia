import { describe, expect, it } from 'vitest'
import type { ComfyBatch, Pipeline, RunDetail, Step } from '@contract'
import { byDay, comfyWorks, countWorks, filterWorks, readFilter, reuseWorks, worksOf, worksPath, type Work } from './works'

const at = (day: number, h: number, m = 0) => new Date(2026, 11, day, h, m).toISOString()
const style = {
  id: 'style-edit', title: 'Смена стиля', task: 'restyle', kind: 'image', each: { param: 'image', max: 9 },
  params: [{ name: 'image', type: 'image' }, { name: 'prompt', type: 'text' }], presets: [{ id: 'oil', label: 'Масло', values: {} }],
} as unknown as Pipeline
const scene = { id: 'scene', title: 'Товар в сцене', task: 'product-scene', kind: 'image', each: { param: 'seed', max: 8 }, params: [{ name: 'image', type: 'image' }, { name: 'seed', type: 'seed' }] } as unknown as Pipeline
const film = { id: 'film', title: 'Ролик', task: 'film', kind: 'video', params: [{ name: 'film', type: 'text', json: true }] } as unknown as Pipeline
const voice = { id: 'voice', title: 'Голос', kind: 'audio', each: { param: 'text', max: 40 }, params: [{ name: 'text', type: 'text' }] } as unknown as Pipeline
const pipelines = [style, scene, film, voice]

const res = (path: string, over: object = {}) => ({ url: `/f/${path}`, path, gpuSeconds: 7, kind: 'image', width: 800, height: 600, seconds: null, bytes: 1, ...over }) as NonNullable<Step['result']>
const step = (seq: number, over: Partial<Step> = {}) => ({ seq, status: 'succeeded', item: 'u-1.png', variant: null, result: res(`r${seq}.png`), starred: false, error: null, updatedAt: at(29, 10), ...over }) as Step
const run = (id: string, pipelineId: string, steps: Step[], over: object = {}) =>
  ({ run: { id, pipelineId, status: 'succeeded', params: {}, vary: null, items: [], steps: steps.length, itemNames: { 'u-1.png': 'cafe.png' }, createdAt: at(29, 9), ...over }, steps, events: [] }) as unknown as RunDetail
const thumb = (r: { path: string }) => `/t/${r.path}`
const make = (...d: RunDetail[]) => worksOf(d, pipelines, thumb)

describe('работы: из готовых шагов', () => {
  it('работа — готовый шаг: имя файла у человека, чем сделано, превью; остальное не попадает', () => {
    const w = make(run('r', 'style-edit', [step(1, { variant: 'oil', starred: true }), step(2, { status: 'failed', result: null }), step(3, { status: 'submitted', result: null })], { vary: { param: 'preset', values: ['oil'] } }))
    expect(w).toHaveLength(1)
    expect(w[0]).toMatchObject({ id: 'r:1', runId: 'r', seq: 1, row: 'u-1.png', cid: 'oil', kind: 'image', title: 'cafe.png', how: 'Масло', task: 'restyle', thumb: '/t/r1.png', root: 'outputs', path: 'r1.png', width: 800, height: 600, starred: true, item: 'u-1.png' })
  })
  it('«результат» ничего не говорит — вместо него пусто: подпишет задача', () => {
    expect(make(run('r', 'style-edit', [step(1)]))[0]!.how).toBe('')
  })
  it('сиды: имя — файл товара, сравнивать «по файлу» нечем', () => {
    const w = make(run('r', 'scene', [step(1, { item: 42 })], { params: { image: 'u-1.png' } }))
    expect(w[0]).toMatchObject({ title: 'cafe.png', how: 'сид 42', row: 'r', cid: 'step-1', item: null, task: 'product-scene' })
  })
  it('без файла на входе: имя из описания, а нет его — имя файла результата', () => {
    const one = (film: string) => make(run('r', 'film', [step(1, { item: null, result: res('x/film-1.mp4', { kind: 'video', seconds: 90 }) })], { params: { film } }))[0]!
    expect(one('{"title":"Очередь"}')).toMatchObject({ title: 'Очередь', kind: 'video', seconds: 90, task: 'film' })
    expect(one('{}').title).toBe('film-1.mp4')
  })
  it('звук и текст не теряются: имя — сама строка', () => {
    const w = make(run('r', 'voice', [step(1, { item: 'Раз.', result: res('l.wav', { kind: 'audio', width: null, height: null, seconds: 2 }) }), step(2, { item: 'Вопрос?', result: res('a.txt', { kind: 'text', width: null, height: null, text: 'Ответ.' }) })]))
    expect(w.map((x) => [x.kind, x.title, x.text])).toEqual([['audio', 'Раз.', null], ['text', 'Вопрос?', 'Ответ.']])
    expect(w[0]).toMatchObject({ how: 'Голос', task: 'other' }) // задачи у пайплайна нет — называем его самого: «Другое» ничего не говорит
  })
  it('пайплайна больше нет — работа остаётся, в «Другом»', () => {
    expect(make(run('r', 'gone', [step(1)]))[0]).toMatchObject({ task: 'other', title: 'cafe.png', item: null })
  })
  it('новые дни сверху, внутри дня — порядок прогонов и шагов', () => {
    const w = make(
      run('new', 'style-edit', [step(1), step(2, { updatedAt: at(29, 11) })]),
      run('old', 'style-edit', [step(1, { updatedAt: at(28, 23) }), step(2, { updatedAt: at(29, 1) })], { createdAt: at(28, 22) }),
    )
    expect(w.map((x) => x.id)).toEqual(['new:1', 'new:2', 'old:2', 'old:1'])
  })
})

describe('работы: файлы самого ComfyUI', () => {
  it('без звезды и прогона, вход для пайплайна — корень comfy', () => {
    const b = { id: 'b', folder: 'портреты', at: at(28, 9), items: [{ fsItem: 'fs:comfy/портреты/a.png', name: 'a.png', folder: 'портреты', mtime: at(28, 9), size: 1, kind: 'image', thumb: '/t', file: '/f', width: 10, height: 20 }] } as ComfyBatch
    expect(comfyWorks([b])[0]).toMatchObject({ id: 'fs:comfy/портреты/a.png', runId: null, starred: null, root: 'comfy', path: 'портреты/a.png', title: 'a.png', how: 'портреты', url: '/f', thumb: '/t' })
  })
})

describe('работы: фильтр, поиск, счёт', () => {
  const list = make(
    run('a', 'style-edit', [step(1, { starred: true }), step(2)], { params: { prompt: 'Тёплый свет, масло' } }),
    run('b', 'scene', [step(1, { item: 42 })], { params: { image: 'tube.png', prompt: 'камень и вода' } }),
  )
  const ids = (w: Work[]) => w.map((x) => x.id)
  it('всё, отмеченные, задача', () => {
    expect(ids(filterWorks(list, { show: 'all', task: null }))).toEqual(['a:1', 'a:2', 'b:1'])
    expect(ids(filterWorks(list, { show: 'starred', task: null }))).toEqual(['a:1'])
    expect(ids(filterWorks(list, { show: 'all', task: 'product-scene' }))).toEqual(['b:1'])
  })
  it('поиск: имя файла, имя результата, подсказка; несколько слов, регистр и «ё» не мешают', () => {
    const find = (q: string) => ids(filterWorks(list, { show: 'all', task: null }, q))
    expect(find('CAFE')).toEqual(['a:1', 'a:2'])
    expect(find('r2.png')).toEqual(['a:2'])
    expect(find('масло теплый')).toEqual(['a:1', 'a:2'])
    expect(find(' ')).toHaveLength(3)
    expect(find('камень масло')).toEqual([])
  })
  it('счётчики: только задачи, где что-то есть', () => {
    expect(countWorks(list)).toEqual({ all: 3, starred: 1, tasks: { restyle: 2, 'product-scene': 1 } })
  })
  it('дни словами', () => {
    const w = make(run('a', 'style-edit', [step(1), step(2)]), run('b', 'style-edit', [step(1, { updatedAt: at(28, 9) })], { createdAt: at(28, 8) }), run('c', 'style-edit', [step(1, { updatedAt: at(3, 9) })], { createdAt: at(3, 8) }))
    expect(byDay(w, new Date(2026, 11, 29, 15).getTime()).map((d) => [d.title, d.items.length])).toEqual([['Сегодня', 2], ['Вчера', 1], ['3 декабря', 1]])
  })
})

describe('работы: адрес', () => {
  it('фильтр туда и обратно; незнакомое — «всё»', () => {
    const back = (p: string) => readFilter(new URLSearchParams(p.split('?')[1]))
    expect(worksPath({ show: 'all', task: null })).toBe('/works')
    expect(back(worksPath({ show: 'starred', task: null }))).toEqual({ show: 'starred', task: null })
    expect(back(worksPath({ show: 'all', task: 'upscale' }))).toEqual({ show: 'all', task: 'upscale' })
    expect(back('/works?show=ерунда')).toEqual({ show: 'all', task: null })
  })
})

describe('работы: опрос раз в две секунды ничего не дёргает', () => {
  const d = (starred: boolean) => run('a', 'style-edit', [step(1), step(2, { starred })])
  it('ничего не поменялось — тот же список, те же объекты', () => {
    const a = make(d(false))
    expect(reuseWorks(a, make(d(false)))).toBe(a)
  })
  it('поменялась одна работа — новая только она', () => {
    const a = make(d(false)), b = reuseWorks(a, make(d(true)))
    expect(b).not.toBe(a)
    expect(b[0]).toBe(a[0])
    expect(b[1]!.starred).toBe(true)
  })
})
