import { describe, expect, it } from 'vitest'
import type { ModelFile, PipelineParam } from '@contract'
import { modelFits, modelLabel, modelOptions } from './models'
import { compareParam } from './request'

const file = (name: string, family: string | null, bytes = 11_900_000_000): ModelFile => ({ name, kind: 'diffusion', family, familySource: family ? 'folder' : null, bytes })
const param = { name: 'model', type: 'model', label: 'Модель', node: 'n', input: 'unet_name', kind: 'diffusion', family: 'krea2', compare: true } as PipelineParam
const files = [file('krea2_turbo.safetensors', null), file('krea2/pn.safetensors', 'krea2'), file('WanVideo/wan.gguf', 'WanVideo')]

describe('файлы моделей в форме', () => {
  it('подходят: свои по семейству и без семейства; чужие — нет', () => {
    expect(files.map((f) => modelFits(param, f))).toEqual([true, true, false])
    expect(modelFits({}, files[2]!)).toBe(true) // у параметра семьи нет — подходит всё
  })
  it('список: только подходящие; выбранное, которого нет на диске, остаётся первым', () => {
    expect(modelOptions(param, files, 'krea2/pn.safetensors')).toEqual(['krea2_turbo.safetensors', 'krea2/pn.safetensors'])
    expect(modelOptions(param, files, 'пропал.safetensors')[0]).toBe('пропал.safetensors')
  })
  it('строка: имя, размер, семейство', () => {
    expect(modelLabel(files[1]!, (id) => (id === 'krea2' ? 'Krea 2' : id))).toBe('krea2/pn.safetensors · 11,9 ГБ · Krea 2')
    expect(modelLabel(files[0]!, (id) => id)).toContain('семейство не указано')
  })
  it('сравнение работает и для параметра-модели', () => {
    expect(compareParam({ params: [param] } as never)?.name).toBe('model')
  })
})
