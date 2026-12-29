import { describe, expect, it } from 'vitest'
import type { Pipeline, Run } from '@contract'
import { buildTasks } from '@tasks'
import { buildCommands, RECENT } from './commands'
import { findCommands } from './search'

const img = { name: 'image', label: 'Картинки', type: 'image', node: '', input: '' } as Pipeline['params'][number]
const pipelines = [
  { id: 'upscale', title: 'Апскейл', description: '', kind: 'image', task: 'upscale', params: [img], estSeconds: 8, choices: [{ id: 'siax', label: 'Siax', hint: 'мягче' }] },
  { id: 'style-edit', title: 'Смена стиля (Qwen)', description: '', kind: 'image', task: 'restyle', params: [img], estSeconds: 20, choices: [{ id: 'qwen', label: 'Qwen Edit', hint: 'по инструкции' }] },
] as unknown as Pipeline[]
const run = (n: number) => ({ id: `run_${n}`, pipelineId: 'upscale', status: 'succeeded', createdAt: '2026-12-29T10:00:00Z', items: [], itemNames: {}, params: {}, steps: 1, vary: null }) as unknown as Run
const all = buildCommands({ tasks: buildTasks(pipelines).tasks, pipelines, runs: Array.from({ length: 9 }, (_, i) => run(i)), pages: [{ to: '/', label: 'Создать' }, { to: '/map', label: 'Видеокарта' }] })
const go = (q: string) => findCommands(all, q).map((c) => c.to)

describe('buildCommands', () => {
  it('«увеличить фото» — задача, хотя подписана она «Апскейл фото»', () => expect(go('увеличить фото')).toEqual(['/?task=upscale']))
  it('модель ведёт на главный экран уже выбранной; находится и по имени пайплайна', () => {
    expect(go('siax')).toEqual(['/?task=upscale&model=siax'])
    expect(go('смена стиля')).toEqual(['/?task=restyle&model=qwen'])
  })
  it('страница находится и другим словом: «очередь» — «Видеокарта»', () => expect(go('очередь')).toEqual(['/map']))
  it('пустой запрос: задачи, несколько свежих работ, страницы; модели и старое — только по запросу', () => {
    const start = findCommands(all, '')
    expect(start.filter((c) => c.group === 'Последние работы').map((c) => c.to)).toEqual(Array.from({ length: RECENT }, (_, i) => `/runs/run_${i}`))
    expect([...new Set(start.map((c) => c.group))]).toEqual(['Что сделать', 'Последние работы', 'Страницы'])
    expect(go('готово')).toHaveLength(9)
  })
})
