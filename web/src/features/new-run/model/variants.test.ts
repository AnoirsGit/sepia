import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { carryVariant } from './variants'
import { compareRequests } from '@/features/composer/model/compare'

const prm = (name: string, type: string, extra: object = {}) => ({ name, type, label: name, node: name, input: 'x', ...extra })
const mk = (id: string, variant: string, order: number, params: object[]): Pipeline =>
  ({ id, title: id, description: '', kind: 'image', group: { id: 'krea2', order }, variant, params, each: { param: 'image', max: 50 }, lora: { family: 'krea2', after: 'L' }, output: { node: 'o', input: 'i' }, vramGb: 1, estSeconds: 1, models: [] }) as unknown as Pipeline

const image = prm('image', 'image', { required: true })
const simple = mk('s', 'простой', 0, [image, prm('prompt', 'text', { default: 'p' }), prm('steps', 'int', { default: 8 }), prm('denoise', 'select', { options: ['0.3', '0.5'], default: '0.3' }), prm('seed', 'seed')])
const face = mk('f', 'с лицами', 1, [image, prm('prompt', 'text', { default: 'p' }), prm('steps', 'int', { default: 8 }), prm('denoise', 'select', { options: ['0.3', '0.4'], default: '0.3' }), prm('face_prompt', 'text', { default: 'face' }), prm('seed', 'seed')])
const only = mk('o', 'только лица', 2, [image, prm('face_prompt', 'text', { default: 'face' }), prm('seed', 'seed')])
const up = { name: 'cat.png', original: 'cat.png', kind: 'image', url: '/u' } as never
const draft = (over: object = {}) => ({ values: { prompt: 'кот', steps: 12, denoise: '0.5', seed: 7 }, uploads: { image: [up] }, seedCount: 1, vary: null, preset: null,
  loras: [{ name: 'krea2/a.safetensors', strength: 0.8 }, { name: 'qwen/b.safetensors', strength: 1 }], nodes: { 5: { x: 1 } }, save: { dir: 'd', pattern: '' }, ...over }) as never
const fam = (n: string) => (n.startsWith('krea2/') ? 'krea2' : 'qwen')

describe('переключение воркфлоу', () => {
  it('переносит файлы и параметры с тем же именем и типом, своё значение select — если оно есть у нового', () => {
    const d = carryVariant(simple, face, draft(), fam)
    expect(d.values).toEqual({ prompt: 'кот', steps: 12, denoise: '0.3', seed: 7, face_prompt: 'face' }) // 0.5 у «с лицами» нет → по умолчанию
    expect(d.uploads.image).toEqual([up])
    expect(d.save).toEqual({ dir: 'd', pattern: '' })
  })
  it('LoRA остаются, если семейство совпало; правки нод — нет', () => {
    const d = carryVariant(simple, only, draft(), fam)
    expect(d.loras).toEqual([{ name: 'krea2/a.safetensors', strength: 0.8 }])
    expect(d.nodes).toEqual({})
  })
  it('параметры, которых нет у нового варианта, не просачиваются', () => {
    const d = carryVariant(simple, only, draft(), fam)
    expect(Object.keys(d.values).sort()).toEqual(['face_prompt', 'seed'])
  })
  it('туда и обратно подсказка сохраняется', () => {
    const there = carryVariant(simple, face, draft(), fam)
    expect(carryVariant(face, simple, there, fam).values.prompt).toBe('кот')
  })
})

describe('«сравнить варианты»', () => {
  it('по запросу на вариант группы, в её порядке, с теми же файлами', () => {
    const { runs, skipped } = compareRequests([face, only, simple], face, draft(), [up], fam)
    expect(runs.map((r) => r.pipeline.id)).toEqual(['s', 'f', 'o'])
    expect(runs.every((r) => r.req.items?.[0] === 'cat.png')).toBe(true)
    expect(runs[0]!.req.params.prompt).toBe('кот')
    expect(skipped).toEqual([])
  })
  it('вариант, которому файлы не подходят, пропускается', () => {
    const single = { ...only, each: undefined } as Pipeline
    const { runs, skipped } = compareRequests([simple, single], simple, draft(), [up, { name: 'b.png', original: 'b.png', kind: 'image', url: '/b' } as never], fam)
    expect(runs.map((r) => r.pipeline.id)).toEqual(['s'])
    expect(skipped.map((x) => x.id)).toEqual(['o'])
  })
})
