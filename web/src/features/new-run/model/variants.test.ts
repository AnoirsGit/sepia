import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { carryVariant } from './variants'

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

describe('перенос к другой модели (шаг 6в)', () => {
  const styled = (id: string, prompts: Record<string, string>): Pipeline => ({ ...simple, id, presets: Object.entries(prompts).map(([k, v]) => ({ id: k, label: k, values: { prompt: v } })) }) as Pipeline
  const krea = styled('krea', { photo: 'Krea photo', tarot: 'Krea tarot' })
  const qwen = styled('qwen', { photo: 'Qwen photo', anime: 'Qwen anime' })
  it('значение по умолчанию старого пайплайна не переезжает: у нового своё', () => {
    const k = { ...simple, params: simple.params.map((x) => (x.name === 'prompt' ? { ...x, default: 'фото, как у Krea' } : x)) } as Pipeline
    const q = { ...simple, id: 'q', params: simple.params.map((x) => (x.name === 'prompt' ? { ...x, default: 'Convert…' } : x)) } as Pipeline
    expect(carryVariant(k, q, draft({ values: { prompt: 'фото, как у Krea' } }), fam).values.prompt).toBe('Convert…')
    expect(carryVariant(k, q, draft({ values: { prompt: 'кот' } }), fam).values.prompt).toBe('кот')
  })
  it('стиль с тем же ключом остаётся — со значениями нового; чужой стиль не тащит свою подсказку', () => {
    const photo = carryVariant(krea, qwen, draft({ preset: 'photo', values: { prompt: 'Krea photo' } }), fam)
    expect([photo.preset, photo.values.prompt]).toEqual(['photo', 'Qwen photo'])
    const tarot = carryVariant(krea, qwen, draft({ preset: 'tarot', values: { prompt: 'Krea tarot' } }), fam)
    expect([tarot.preset, tarot.values.prompt]).toEqual([null, 'p'])
  })
  it('сравнение стилей — по тем, что у нового есть; один остался — обычный стиль', () => {
    const two = carryVariant(krea, { ...qwen, presets: [...qwen.presets!, { id: 'tarot', label: 't', values: { prompt: 'Qwen tarot' } }] } as Pipeline, draft({ vary: { param: 'preset', values: ['photo', 'tarot'] } }), fam)
    expect(two.vary).toEqual({ param: 'preset', values: ['photo', 'tarot'] })
    const one = carryVariant(krea, qwen, draft({ vary: { param: 'preset', values: ['photo', 'tarot'] } }), fam)
    expect([one.vary, one.preset, one.values.prompt]).toEqual([null, 'photo', 'Qwen photo'])
  })
})
