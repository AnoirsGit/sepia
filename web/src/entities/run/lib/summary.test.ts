import { describe, expect, it } from 'vitest'
import type { Pipeline, Run } from '@contract'
import { runTitle } from './summary'

const pipeline = { id: 'film', title: 'Ролик из описания', params: [{ name: 'film', type: 'text', json: true }] } as unknown as Pipeline
const run = (film: unknown) => ({ id: '1', pipelineId: 'film', params: { film }, items: [], itemNames: {}, steps: 1 }) as unknown as Run

describe('заголовок прогона из описания', () => {
  it('берёт название из JSON', () => { expect(runTitle(run('{"title":" Кто доделает за убитым "}'), pipeline)).toBe('Ролик из описания · Кто доделает за убитым') })
  it('у съёмки Unity — имя сцены', () => { expect(runTitle(run('{"unity":1,"shot":"Cube"}'), pipeline)).toBe('Ролик из описания · Cube') })
  it('без названия и на битом JSON — только имя пайплайна', () => {
    for (const x of ['{}', '{', 'null', '{"title":5}', undefined]) expect(runTitle(run(x), pipeline)).toBe('Ролик из описания')
  })
})
