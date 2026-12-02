import { describe, expect, it } from 'vitest'
import { addLora, appendTrigger, checkLoraFile, clampStrength, loraBase, loraLabel, looksLikeLoraLink, removeLora, setStrength, sizeText } from './loras'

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
