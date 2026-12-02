import { describe, expect, it } from 'vitest'
import type { NodeGroup, NodeInput } from '@contract'
import { nodesText } from '@/entities/run/lib/summary'
import { buildRequest, defaultValues, type Draft } from './request'
import { countEdits, filterGroups, isChanged, isStrength, resetEdit, restoreStrength, setEdit, valueOf } from './nodes'

const inp = (nodeId: string, input: string, value: NodeInput['value'], more: Partial<NodeInput> = {}): NodeInput =>
  ({ nodeId, title: 'KSampler', classType: 'KSampler', input, value, type: 'int', typed: true, ...more })
const steps = inp('21', 'steps', 4)
const lora = inp('7', 'strength_model', 0.8, { title: 'Skin LoRA', classType: 'LoraLoaderModelOnly', type: 'float' })

describe('правки нод в форме', () => {
  it('правка отличается от графа — записывается; равна графу — это не правка', () => {
    let e = setEdit({}, steps, 6)
    expect(e).toEqual({ 21: { steps: 6 } })
    expect(isChanged(e, steps)).toBe(true)
    expect(valueOf(e, steps)).toBe(6)
    e = setEdit(e, steps, 4)
    expect(e).toEqual({})
    expect(isChanged(e, steps)).toBe(false)
    expect(valueOf(e, steps)).toBe(4)
  })
  it('сброс убирает вход и пустую ноду, соседние правки остаются', () => {
    let e = setEdit(setEdit({}, steps, 6), inp('21', 'cfg', 1), 2)
    e = resetEdit(e, steps)
    expect(e).toEqual({ 21: { cfg: 2 } })
    expect(countEdits(resetEdit(e, inp('21', 'cfg', 1)))).toBe(0)
    expect(countEdits(setEdit(e, lora, 0))).toBe(2)
  })
  it('«выключить» — сила 0; вернуть — значение из графа, а если там 0 — единица', () => {
    expect(isStrength(lora)).toBe(true)
    expect(isStrength(steps)).toBe(false)
    expect(setEdit({}, lora, 0)).toEqual({ 7: { strength_model: 0 } })
    expect(restoreStrength(lora)).toBe(0.8)
    expect(restoreStrength({ ...lora, value: 0 })).toBe(1)
  })
  it('поиск: по названию ноды, классу, входу и группе; пустые группы уходят', () => {
    const groups: NodeGroup[] = [{ id: 'sampler', label: 'Сэмплер', inputs: [steps, inp('21', 'cfg', 1)] }, { id: 'lora', label: 'LoRA в графе', inputs: [lora] }]
    expect(filterGroups(groups, '')).toBe(groups)
    expect(filterGroups(groups, 'cfg').map((g) => [g.id, g.inputs.length])).toEqual([['sampler', 1]])
    expect(filterGroups(groups, 'skin').map((g) => g.id)).toEqual(['lora'])
    expect(filterGroups(groups, 'LoraLoader').map((g) => g.id)).toEqual(['lora'])
    expect(filterGroups(groups, 'сэмплер')[0]!.inputs).toHaveLength(2) // совпала группа целиком
    expect(filterGroups(groups, 'нет такого')).toEqual([])
  })
  it('в запрос идут только правки; в заголовке прогона — «изменено в нодах: N»', () => {
    const p = { id: 'x', title: 'X', description: '', kind: 'image', params: [], output: { node: 'n', input: 'i' }, vramGb: 1, estSeconds: 1, models: [] } as never
    const d: Draft = { values: defaultValues(p), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } }
    expect(buildRequest(p, d).nodes).toBeUndefined()
    expect(buildRequest(p, { ...d, nodes: { 21: { steps: 6 }, 7: { strength_model: 0 } } }).nodes).toEqual({ 21: { steps: 6 }, 7: { strength_model: 0 } })
    expect(nodesText({ nodes: { 21: { steps: 6 }, 7: { strength_model: 0 } } })).toBe('изменено в нодах: 2')
    expect(nodesText({ nodes: {} })).toBe('')
  })
})
