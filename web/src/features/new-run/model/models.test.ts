import { describe, expect, it } from 'vitest'
import type { Draft } from '@/features/new-run/model/request'
import type { ModelFile, Pipeline, PipelineParam } from '@contract'
import { extFits, modelChoices, modelFits, modelLabel, modelOptions, noFamily, valueFits } from './models'
import { carryFields } from './loras'
import { loadLast } from '@/features/composer/model/composer'
import { compareParam } from './request'

const file = (name: string, family: string | null, bytes = 11_900_000_000, kind: ModelFile['kind'] = 'diffusion'): ModelFile => ({ name, kind, family, familySource: family ? 'folder' : null, bytes })
const param = { name: 'model', type: 'model', label: 'Модель', node: 'n', input: 'unet_name', kind: 'diffusion', family: 'krea2', default: 'krea2/pn.safetensors', compare: true } as PipelineParam
const qwenParam = { name: 'model', type: 'model', label: 'Модель', node: 'n', input: 'unet_name', kind: 'diffusion', family: 'qwen', default: 'qwen-image-edit-2511-Q5_K_M.gguf' } as PipelineParam
const files = [file('krea2_turbo.safetensors', null), file('krea2/pn.safetensors', 'krea2'), file('WanVideo/wan.gguf', 'WanVideo')]

describe('файлы моделей в форме', () => {
  it('подходят: свои по семейству и без семейства; чужие и чужого формата — нет', () => {
    expect(files.map((f) => modelFits(param, f))).toEqual([true, true, false])
    expect(modelFits({ type: 'model' } as PipelineParam, files[2]!)).toBe(true) // у параметра семьи нет — подходит всё
    expect(modelFits(qwenParam, file('qwen-edit.safetensors', 'qwen'))).toBe(false) // загрузчик GGUF .safetensors не откроет
    expect(modelFits(qwenParam, file('qwen-edit.gguf', 'qwen'))).toBe(true)
  })
  it('список: только подходящие; выбранное, которого нет на диске, остаётся первым', () => {
    expect(modelOptions(param, files, 'krea2/pn.safetensors')).toEqual(['krea2/pn.safetensors', 'krea2_turbo.safetensors'])
    expect(modelOptions(param, files, 'пропал.safetensors')[0]).toBe('пропал.safetensors')
  })
  it('порядок: своё семейство, затем «не указано»; чужое — только под «показать все» и недоступным, с причиной', () => {
    const hidden = modelChoices(param, files, 'krea2/pn.safetensors', false)
    expect(hidden.options).toEqual(['krea2/pn.safetensors', 'krea2_turbo.safetensors'])
    expect(hidden.blocked).toEqual({})
    const all = modelChoices(param, files, 'krea2/pn.safetensors', true)
    expect(all.options).toEqual(['krea2/pn.safetensors', 'krea2_turbo.safetensors', 'WanVideo/wan.gguf'])
    expect(all.blocked['WanVideo/wan.gguf']).toMatch(/другое семейство|формат/)
  })
  it('в форме Qwen файл Krea 2 из корня папки не виден (после определения семейства по имени)', () => {
    const list = [file('krea2_turbo_int8_convrot.safetensors', 'krea2'), file('qwen-image-edit-2511-Q5_K_M.gguf', 'qwen'), file('mystery.gguf', null)]
    expect(modelChoices(qwenParam, list, 'qwen-image-edit-2511-Q5_K_M.gguf', false).options).toEqual(['qwen-image-edit-2511-Q5_K_M.gguf', 'mystery.gguf'])
  })
  it('апскейлер: строка — имя и размер без слов про семейство; файл .pth подходит, все видны', () => {
    const up = { name: 'model', type: 'model', label: 'Модель', node: 'n', input: 'model_name', kind: 'upscale', default: '4x-UltraSharp.pth' } as PipelineParam
    const ups = [file('4x-UltraSharp.pth', null, 67_000_000, 'upscale'), file('realesrganX4plus_v1.pt', null, 67_000_000, 'upscale')]
    expect(modelLabel(ups[0]!, (id) => id)).toBe('4x-UltraSharp.pth · 64 МБ'.replace('64 МБ', modelLabel(ups[0]!, (id) => id).split(' · ')[1]!))
    expect(modelLabel(ups[0]!, (id) => id)).not.toContain('семейство')
    expect(noFamily('upscale') && noFamily('seedvr2') && !noFamily('diffusion')).toBe(true)
    expect(ups.every((f) => modelFits(up, f))).toBe(true)
    expect(modelChoices(up, ups, '4x-UltraSharp.pth', false).options).toEqual(['4x-UltraSharp.pth', 'realesrganX4plus_v1.pt'])
  })
  it('строка: имя, размер, семейство', () => {
    expect(modelLabel(files[1]!, (id) => (id === 'krea2' ? 'Krea 2' : id))).toBe('krea2/pn.safetensors · 11,9 ГБ · Krea 2')
    expect(modelLabel(files[0]!, (id) => id)).toContain('семейство не указано')
  })
  it('сравнение работает и для параметра-модели', () => {
    expect(compareParam({ params: [param] } as never)?.name).toBe('model')
  })
  it('формат: GGUF-загрузчик берёт только .gguf, UNETLoader — не .gguf', () => {
    expect(extFits(qwenParam, 'a.safetensors')).toBe(false)
    expect(extFits(param, 'a.gguf')).toBe(false)
    expect(extFits({ type: 'model', kind: 'vae' } as PipelineParam, 'a.gguf')).toBe(true)
  })
})

describe('значение model/lora по одному имени', () => {
  const lora = { name: 'style_lora', type: 'lora', family: 'krea2', label: 'L', node: 'n', input: 'lora_name' } as PipelineParam
  it('семейство по папке и по имени', () => {
    expect(valueFits(qwenParam, 'krea2_turbo_int8_convrot.safetensors')).toBe(false)
    expect(valueFits(qwenParam, 'qwen-image-edit-2511-Q5_K_M.gguf')).toBe(true)
    expect(valueFits(lora, 'krea2/x.safetensors')).toBe(true)
    expect(valueFits(lora, 'qwen/x.safetensors')).toBe(false)
    expect(valueFits(lora, 'x.safetensors')).toBe(true) // семейство не угадать — не режем
    expect(valueFits(lora, '')).toBe(false)
  })
  it('семейство из списка с диска главнее догадки', () => {
    expect(valueFits(lora, 'qwen/x.safetensors', () => 'krea2')).toBe(true)
  })
})

const mk = (id: string, params: object[], lora?: { family: string }): Pipeline => ({ id, title: id, description: '', kind: 'image', params, lora: lora && { ...lora, after: 'L' }, output: { node: 'o', input: 'i' }, vramGb: 1, estSeconds: 1, models: [] }) as unknown as Pipeline
const draft = (values: Draft['values']): Draft => ({ values, uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })

describe('перенос между пайплайнами', () => {
  const krea = mk('k', [param, { name: 'prompt', type: 'text' }])
  const qwen = mk('q', [qwenParam, { name: 'prompt', type: 'text' }])
  it('модель другого семейства и формата не переезжает: остаётся по умолчанию', () => {
    const { values } = carryFields(krea, qwen, draft({ model: 'krea2_turbo_int8_convrot.safetensors', prompt: 'кот' }))
    expect(values.model).toBe('qwen-image-edit-2511-Q5_K_M.gguf')
    expect(values.prompt).toBe('кот')
  })
  it('подходящая модель переезжает', () => {
    const q2 = mk('q2', [{ ...qwenParam, default: 'qwen-image-edit-2511-Q4.gguf' }])
    expect(carryFields(qwen, q2, draft({ model: 'qwen-edit-other.gguf' })).values.model).toBe('qwen-edit-other.gguf')
  })
})

describe('запомненные значения', () => {
  const qwen = mk('qwen-mem', [qwenParam, { name: 'style_lora', type: 'lora', family: 'qwen', default: 'qwen/a.safetensors', label: 'L', node: 'n', input: 'x' }], { family: 'qwen' })
  it('чужая модель и LoRA отбрасываются, нормальные остаются', () => {
    const store = new Map<string, string>()
    const ls = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    ;(globalThis as { localStorage?: unknown }).localStorage = ls
    store.set('sepia.last.qwen-mem', JSON.stringify({ values: { model: 'krea2_turbo_int8_convrot.safetensors', style_lora: 'krea2/x.safetensors', prompt: 'p' }, styles: [], loras: [{ name: 'krea2/y.safetensors', strength: 1 }, { name: 'qwen/z.safetensors', strength: 1 }] }))
    const d = loadLast(qwen)
    expect(d.values.model).toBe('qwen-image-edit-2511-Q5_K_M.gguf')
    expect(d.values.style_lora).toBe('qwen/a.safetensors')
    expect(d.values.prompt).toBe('p')
    expect(d.loras.map((l) => l.name)).toEqual(['qwen/z.safetensors'])
  })
})
