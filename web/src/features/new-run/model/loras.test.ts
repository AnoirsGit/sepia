import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { carryDraft, familyName, pipelinesForFamily, sourceText, addLora, appendTrigger, checkLoraFile, clampStrength, loraBase, loraLabel, looksLikeLoraLink, removeLora, setStrength, sizeText } from './loras'

describe('LoRA в форме', () => {
  it('добавляем с силой 1, без повторов и не больше шести', () => {
    let l = addLora([], 'qwen/a.safetensors')
    expect(l).toEqual([{ name: 'qwen/a.safetensors', strength: 1 }])
    expect(addLora(l, 'qwen/a.safetensors')).toHaveLength(1)
    for (let i = 0; i < 9; i++) l = addLora(l, `qwen/x${i}.safetensors`)
    expect(l).toHaveLength(6)
  })
  it('сила: −2…2, шаг 0,05', () => {
    expect(clampStrength(3)).toBe(2)
    expect(clampStrength(-5)).toBe(-2)
    expect(clampStrength(0.83)).toBe(0.85)
    expect(clampStrength(NaN)).toBe(1)
    expect(setStrength([{ name: 'a', strength: 1 }], 'a', 0.5)).toEqual([{ name: 'a', strength: 0.5 }])
    expect(removeLora([{ name: 'a', strength: 1 }], 'a')).toEqual([])
  })
  it('названия', () => {
    expect(loraBase('qwen/anime.safetensors')).toBe('anime')
    expect(loraLabel({ name: 'qwen/anime.safetensors', title: 'Anime 2511' })).toBe('Anime 2511')
    expect(loraLabel({ name: 'qwen/anime.safetensors', title: null })).toBe('anime')
  })
  it('триггер дописывается через запятую и не повторяется', () => {
    expect(appendTrigger('a cat', 'film grain')).toBe('a cat, film grain')
    expect(appendTrigger('a cat, film grain', 'Film Grain')).toBe('a cat, film grain')
    expect(appendTrigger('', 'x')).toBe('x')
    expect(appendTrigger('a cat, ', 'x')).toBe('a cat, x')
  })
  it('какие файлы берём', () => {
    expect(checkLoraFile('a.safetensors')).toBeNull()
    expect(checkLoraFile('a.ckpt')).toContain('выполнить чужой код')
    expect(checkLoraFile('a.pt')).toContain('.safetensors')
    expect(checkLoraFile('a.zip')).toBe('Нужен файл .safetensors.')
  })
  it('ссылки и размер', () => {
    expect(looksLikeLoraLink('https://huggingface.co/x/y/resolve/main/a.safetensors')).toBe(true)
    expect(looksLikeLoraLink('https://civitai.com/api/download/models/1')).toBe(true)
    expect(looksLikeLoraLink('https://evil.example/a')).toBe(false)
    expect(sizeText(295_000_000)).toBe('295 МБ')
    expect(sizeText(1_500_000_000)).toBe('1,5 ГБ')
    expect(sizeText(2000)).toBe('2 КБ')
  })
})

describe('смена пайплайна из-за LoRA другого семейства', () => {
  const p = (id: string, family: string, params: Pipeline['params']): Pipeline =>
    ({ id, title: id, description: '', kind: 'image', params, lora: { family, after: 'x' }, output: { node: 'n', input: 'i' }, vramGb: 1, estSeconds: 1, models: [] })
  const text = { name: 'prompt', type: 'text' as const, label: 'Подсказка', node: 'a', input: 'text' }
  const img = { name: 'image', type: 'image' as const, label: 'Фото', node: 'b', input: 'image' }
  const style = p('style-edit', 'qwen', [text, img, { name: 'mode', type: 'select', label: 'Режим', node: 'c', input: 'm', options: ['a', 'b'], default: 'a' }])
  const krea = p('krea2-i2i', 'krea2', [text, img, { name: 'mode', type: 'select', label: 'Режим', node: 'c', input: 'm', options: ['x', 'y'], default: 'x' }, { name: 'steps', type: 'int', label: 'Шаги', node: 'd', input: 's', default: 20 }])
  const upload = { name: 'cat.png', url: '/u/cat.png' } as never
  const draft = { values: { prompt: 'кот в шляпе', mode: 'b' }, uploads: { image: [upload] }, seedCount: 3, vary: { param: 'mode', values: ['a', 'b'] }, preset: 'watercolor',
    loras: [{ name: 'qwen/old.safetensors', strength: 0.5 }, { name: 'krea/other.safetensors', strength: 0.7 }], nodes: { 21: { steps: 6 } }, save: { dir: 'клиент', pattern: '' } }
  const fam: Record<string, string> = { 'qwen/old.safetensors': 'qwen', 'krea/other.safetensors': 'krea2' }

  it('подсказка, файлы и «куда сохранить» остаются, чужие значения и стиль — нет, LoRA нужного семейства добавлена', () => {
    const d = carryDraft(style, krea, draft, 'krea2/film.safetensors', (n) => fam[n])
    expect(d.values).toEqual({ prompt: 'кот в шляпе', mode: 'x', steps: 20 }) // mode — select с другими вариантами: берём значение по умолчанию нового
    expect(d.uploads.image).toEqual([upload])
    expect(d.save).toEqual({ dir: 'клиент', pattern: '' })
    expect(d.seedCount).toBe(3)
    expect(d.preset).toBeNull()
    expect(d.vary).toBeNull()
    expect(d.loras).toEqual([{ name: 'krea/other.safetensors', strength: 0.7 }, { name: 'krea2/film.safetensors', strength: 1 }])
  })
  it('пайплайны семейства, названия и источники', () => {
    expect(pipelinesForFamily([style, krea], 'krea2').map((x) => x.id)).toEqual(['krea2-i2i'])
    expect(pipelinesForFamily([style, krea], 'flux')).toEqual([])
    expect(familyName([{ id: 'krea2', label: 'Krea 2' }], 'krea2')).toBe('Krea 2')
    expect(familyName([], 'x')).toBe('x')
    expect(sourceText('manual')).toBe('выбрано вручную')
    expect(sourceText('file')).toBe('записано в файле')
    expect(sourceText('folder')).toBe('по папке')
  })
})
