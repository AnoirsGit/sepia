import { describe, expect, it } from 'vitest'
import type { Pipeline, Step } from '@contract'
import { modelName, promptLabel, ruNumber, stepCaption, variantLabel } from './labels'

const P = {
  params: [{ name: 'prompt', type: 'text', default: 'Default' }, { name: 'style_lora_strength', type: 'select', label: 'Сила стилевой LoRA' }],
  presets: [{ id: 'oil', label: 'Масло', values: {} }],
} as unknown as Pipeline
const step = (variant: string | number | null) => ({ variant } as unknown as Step)

describe('человеческие подписи', () => {
  it('модели', () => {
    expect(modelName('RealESRGAN_x2plus.pth')).toBe('×2, быстрый')
    expect(modelName('4x-UltraSharp.pth')).toBe('×4, резкий')
    expect(modelName('4x_NMKD-Siax_200k.pth')).toBe('×4, мягкий')
    expect(modelName('4xLSDIR.pth')).toBe('×4, фото')
    expect(modelName('realesr-animevideov3.pth')).toBe('аниме ×4')
    expect(modelName('my-model.pth')).toBe('my-model')
  })
  it('русская запятая', () => {
    expect(ruNumber('0.8')).toBe('0,8')
    expect(ruNumber(1)).toBe('1')
    expect(ruNumber('abc')).toBe('abc')
  })
  it('что сделано: стиль, параметр сравнения, модель, своя подсказка', () => {
    expect(stepCaption(step('oil'), { params: {}, vary: { param: 'preset', values: ['oil'] } }, P)).toBe('Масло')
    expect(stepCaption(step('0.8'), { params: {}, vary: { param: 'style_lora_strength', values: ['0.8'] } }, P)).toBe('Сила стилевой LoRA 0,8')
    expect(stepCaption(step('4x-UltraSharp.pth'), { params: {}, vary: { param: 'model', values: [] } }, P)).toBe('×4, резкий')
    expect(stepCaption(step(null), { params: { model: '4xLSDIR.pth' }, vary: null }, P)).toBe('×4, фото')
    expect(stepCaption(step(null), { params: { preset: 'oil' }, vary: null }, P)).toBe('Масло')
    expect(stepCaption(step(null), { params: { prompt: 'Make the whole picture blue and calm, please' }, vary: null }, P)).toBe('своя подсказка: “Make the whole picture blue an…”')
    expect(stepCaption(step(null), { params: { prompt: 'Default' }, vary: null }, P)).toBe('результат')
  })
  it('варианты и подсказка', () => {
    expect(variantLabel('oil', P.presets)).toBe('Масло')
    expect(variantLabel(42)).toBe('сид 42')
    expect(promptLabel('  короткая  ')).toBe('своя подсказка: “короткая”')
  })
})
