import { describe, expect, it } from 'vitest'
import type { Pipeline, Upload } from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import { buildRequest, clampInt, compareParam, defaultValues, missingFields, saveErrorField, stepsFormula } from './request'

const up = (name: string): Upload => ({ name, original: name, bytes: 1, url: '', kind: 'image', width: null, height: null, seconds: null })
const U = upscale as unknown as Pipeline
const S = scene as unknown as Pipeline

describe('форма → запрос', () => {
  it('апскейл: каждая картинка — шаг, модель — в params', () => {
    const r = buildRequest(U, { values: defaultValues(U), uploads: { image: [up('a.png'), up('b.png')] }, seedCount: 1, vary: null, save: { dir: '', pattern: '' } })
    expect(r.items).toEqual(['a.png', 'b.png'])
    expect(r.params).toEqual({ model: '4x-UltraSharp.pth' })
  })
  it('товар в сцене: картинка одна, а шаги — по сидам подряд', () => {
    const d = { values: { ...defaultValues(S), prompt: 'мрамор', seed: 100 }, uploads: { image: [up('jar.png')] }, seedCount: 3, vary: null, save: { dir: '', pattern: '' } }
    const r = buildRequest(S, d)
    expect(r.items).toEqual([100, 101, 102])
    expect(r.params).toMatchObject({ image: 'jar.png', prompt: 'мрамор' })
    expect(r.params.seed).toBeUndefined()
  })
  it('число вариантов не больше max пайплайна', () => {
    const r = buildRequest(S, { values: { seed: 1 }, uploads: {}, seedCount: 99, vary: null, save: { dir: '', pattern: '' } })
    expect(r.items).toHaveLength(8)
  })
  it('называет, чего не хватает', () => {
    expect(missingFields(S, { values: defaultValues(S), uploads: {}, seedCount: 1, vary: null, save: { dir: '', pattern: '' } })).toEqual(['Фото товара', 'Сцена'])
    expect(missingFields(U, { values: {}, uploads: { image: [up('a.png')] }, seedCount: 1, vary: null, save: { dir: '', pattern: '' } })).toEqual([])
  })
  it('int зажимается в границы', () => {
    const w = S.params.find((p) => p.name === 'width')!
    expect(clampInt(w, 100)).toBe(512)
    expect(clampInt(w, 9999)).toBe(1536)
    expect(clampInt(w, NaN)).toBe(1024)
  })

  describe('сравнение вариантов', () => {
    const models = ['4x-UltraSharp.pth', '4x_NMKD-Siax_200k.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth']
    const draft = (n: number) => ({ values: defaultValues(U), uploads: { image: Array.from({ length: n }, (_, i) => up(`f${i}.png`)) }, seedCount: 1, save: { dir: '', pattern: '' }, vary: { param: 'model', values: models } })
    it('параметр сравнения находится по метке compare', () => expect(compareParam(U)?.name).toBe('model'))
    it('модель уходит в vary, а не в params', () => {
      const r = buildRequest(U, draft(5))
      expect(r.vary).toEqual({ param: 'model', values: models })
      expect(r.params.model).toBeUndefined()
      expect(r.items).toHaveLength(5)
    })
    it('без сравнения vary в запросе нет', () => {
      expect(buildRequest(U, { ...draft(2), vary: null }).vary).toBeUndefined()
    })
    it('одного значения мало — форма просит хотя бы два', () => {
      expect(missingFields(U, { ...draft(1), vary: { param: 'model', values: [models[0]!] } })).toEqual(['Модель: выбери хотя бы два'])
      expect(missingFields(U, draft(1))).toEqual([])
    })
    it('оценка читается как «5 файлов × 4 модели = 20 шагов»', () => {
      expect(stepsFormula(U, buildRequest(U, draft(5)), 20)).toBe('5 файлов × 4 модели = 20 шагов')
      expect(stepsFormula(U, buildRequest(U, { ...draft(3), vary: null }), 3)).toBe('3 шага')
    })
  })

  describe('куда сохранить', () => {
    const d = (save: { dir: string; pattern: string }) => ({ values: defaultValues(U), uploads: { image: [up('a.png')] }, seedCount: 1, vary: null, save })
    it('пусто — save в запрос не попадает', () => expect(buildRequest(U, d({ dir: '', pattern: '' })).save).toBeUndefined())
    it('вписано — уходит только заполненное', () => {
      expect(buildRequest(U, d({ dir: ' клиент/баннеры ', pattern: '' })).save).toEqual({ dir: 'клиент/баннеры' })
      expect(buildRequest(U, d({ dir: '', pattern: '{name}' })).save).toEqual({ pattern: '{name}' })
    })
    it('ошибка сервера привязывается к полю по первому слову', () => {
      expect(saveErrorField('Папка: «..» нельзя')).toBe('dir')
      expect(saveErrorField('Шаблон: нет подстановки {x}')).toBe('pattern')
      expect(saveErrorField('save.dir: «..» в пути нельзя')).toBe('dir')
      expect(saveErrorField('save.pattern: неизвестная подстановка')).toBe('pattern')
      expect(saveErrorField('Что-то другое')).toBeNull()
    })
  })
})
