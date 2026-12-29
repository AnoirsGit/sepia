import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { buildTasks } from '@tasks'
import { cardsBySection, perRun } from './cards'

const p = (over: Partial<Pipeline>): Pipeline => ({
  id: 'x', title: 'X', description: 'Описание. Второе предложение.', kind: 'image', params: [], output: { node: '', input: '' }, vramGb: 4, estSeconds: 8, models: [], check: null, ...over,
} as Pipeline)
const img = { name: 'image', label: 'Картинки', type: 'image', node: '', input: '' } as Pipeline['params'][number]
const model = (id: string) => ({ id, label: id.toUpperCase(), hint: `про ${id}` })

const list = [
  p({ id: 'words', title: 'Строки → звук', kind: 'audio', params: [{ ...img, name: 'text', type: 'text' }], each: { param: 'text', max: 40 } }),
  p({ id: 'big', title: 'Увеличение', task: 'upscale', params: [img], each: { param: 'image', max: 500 }, choices: [model('a'), model('b')] }),
  p({ id: 'style', title: 'Стиль', task: 'restyle', params: [img], estSeconds: 20, choices: [model('k')] }),
  p({ id: 'style-face', title: 'Стиль с лицами', task: 'restyle', params: [img], estSeconds: 40, choices: [model('k')], toggle: { id: 'faces', label: 'Доводить лица' } }),
]
const { tasks } = buildTasks(list)
const sections = cardsBySection(list, tasks)
const card = (id: string) => sections.flatMap((s) => s.cards).find((c) => c.p.id === id)!

describe('cardsBySection', () => {
  it('разделы — как в меню, пайплайны внутри — в порядке задач; ничего не потеряно', () => {
    expect(sections.map((s) => [s.label, s.cards.map((c) => c.p.id)])).toEqual([['Фото', ['big', 'style', 'style-face']], ['Другое', ['words']]])
  })
  it('фраза — о деле, а не о программе; у задачи «Другое» своей фразы нет — первое предложение описания', () => {
    expect(card('big').phrase).toBe('Сделать картинку больше и чётче')
    expect(card('words').phrase).toBe('Описание.')
  })
  it('«Создать» ведёт на главный экран с задачей и моделью; галочка — в выборе, её адрес не несёт', () => {
    expect(card('big').to).toBe('/?task=upscale&model=a')
    expect(card('style').pick).toEqual({ task: 'restyle', models: ['k'], toggles: [] })
    expect(card('style-face').to).toBe('/?task=restyle&model=k')
    expect(card('style-face').pick).toEqual({ task: 'restyle', models: ['k'], toggles: ['faces'] })
    expect(card('style-face').where).toBe('Стиль → K → «Доводить лица»')
    expect(card('style-face').models).toEqual([{ title: 'K + «Доводить лица»', hint: 'про k' }]) // иначе не отличить от «Стиля»
  })
  it('каталог задач не пришёл — пайплайны всё равно видны, создать ведёт в подробную форму', () => {
    const [only] = cardsBySection(list.slice(1, 2), [])
    expect(only!.label).toBe('Другое')
    expect(only!.cards[0]).toMatchObject({ pick: null, to: '/new?pipeline=big', phrase: 'Описание.' })
  })
})

describe('perRun', () => {
  it('за что платим и сколько берёт за раз — словами', () => {
    expect(perRun(card('big').p)).toBe('~8 с на картинку · до 500 за раз')
    expect(perRun(card('words').p)).toBe('~8 с на строку · до 40 за раз')
    expect(perRun(p({ params: [{ ...img, name: 'seed', type: 'seed' }], each: { param: 'seed', max: 8 }, estSeconds: 50 }))).toBe('~50 с на вариант · до 8 за раз')
    expect(perRun(p({ estSeconds: 60 }))).toBe('~1 мин на запуск')
  })
})
