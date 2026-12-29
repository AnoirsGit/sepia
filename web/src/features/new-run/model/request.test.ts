import { describe, expect, it } from 'vitest'
import type { Pipeline, Quote, Upload } from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import styleEdit from '@pipelines/style-edit/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import { buildRequest, clampInt, compareParam, costText, defaultValues, editValue, missingFields, presetKeys, presetLabel, saveErrorField, selectPreset, setPresetVary, stepsFormula, type Draft } from './request'

const up = (name: string): Upload => ({ name, original: name, bytes: 1, url: '', kind: 'image', width: null, height: null, seconds: null })
const U = upscale as unknown as Pipeline
const S = scene as unknown as Pipeline
const F = film as unknown as Pipeline

describe('форма → запрос', () => {
  it('апскейл: каждая картинка — шаг, модель — в params', () => {
    const r = buildRequest(U, { values: defaultValues(U), uploads: { image: [up('a.png'), up('b.png')] }, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })
    expect(r.items).toEqual(['a.png', 'b.png'])
    expect(r.params).toEqual({ model: '4x-UltraSharp.pth' })
  })
  it('товар в сцене: картинка одна, а шаги — по сидам подряд', () => {
    const d = { values: { ...defaultValues(S), prompt: 'мрамор', seed: 100 }, uploads: { image: [up('jar.png')] }, seedCount: 3, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } }
    const r = buildRequest(S, d)
    expect(r.items).toEqual([100, 101, 102])
    expect(r.params).toMatchObject({ image: 'jar.png', prompt: 'мрамор' })
    expect(r.params.seed).toBeUndefined()
  })
  it('число вариантов не больше max пайплайна', () => {
    const r = buildRequest(S, { values: { seed: 1 }, uploads: {}, seedCount: 99, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })
    expect(r.items).toHaveLength(8)
  })
  it('называет, чего не хватает', () => {
    expect(missingFields(S, { values: defaultValues(S), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })).toEqual(['Фото товара', 'Сцена'])
    expect(missingFields(U, { values: {}, uploads: { image: [up('a.png')] }, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })).toEqual([])
  })
  it('int зажимается в границы', () => {
    const w = S.params.find((p) => p.name === 'width')!
    expect(clampInt(w, 100)).toBe(512)
    expect(clampInt(w, 9999)).toBe(1536)
    expect(clampInt(w, NaN)).toBe(1024)
  })

  it('шаг 10: описание ролика уходит текстом, слово в слово; оба формата — одним прогоном', () => {
    const text = '{\n  "film": 1\n}'
    const base = { values: defaultValues(F), uploads: {}, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } }
    expect(missingFields(F, base)).toEqual(['Описание ролика (JSON)'])
    expect(buildRequest(F, { ...base, values: { ...base.values, film: text } })).toEqual({ pipelineId: 'film', params: { film: text, format: '16x9', quality: 'final' } })
    expect(compareParam(F)?.name).toBe('format')
    expect(buildRequest(F, { ...base, values: { ...base.values, film: text }, vary: { param: 'format', values: ['16x9', '9x16'] } }))
      .toEqual({ pipelineId: 'film', params: { film: text, quality: 'final' }, vary: { param: 'format', values: ['16x9', '9x16'] } })
  })
  it('цена словами: секунды карты; программе без карты — сколько она пойдёт на часах, а не «~0 с карты»', () => {
    expect(costText({ seconds: 90, wallSeconds: 100 } as Quote)).toBe('~1 мин 30 с карты')
    expect(costText({ seconds: 0, wallSeconds: 300 } as Quote)).toBe('без видеокарты, ~5 мин на часах')
  })

  describe('сравнение вариантов', () => {
    const models = ['4x-UltraSharp.pth', '4x_NMKD-Siax_200k.pth', '4xLSDIR.pth', 'RealESRGAN_x4plus.pth']
    const draft = (n: number) => ({ values: defaultValues(U), uploads: { image: Array.from({ length: n }, (_, i) => up(`f${i}.png`)) }, seedCount: 1, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' }, vary: { param: 'model', values: models } })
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
    const d = (save: { dir: string; pattern: string }) => ({ values: defaultValues(U), uploads: { image: [up('a.png')] }, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save })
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

  describe('стили (пресеты)', () => {
    const ST = styleEdit as unknown as Pipeline
    const base = (): Draft => ({ values: defaultValues(ST), uploads: { image: [up('p.png')] }, seedCount: 1, vary: null, preset: null, loras: [], nodes: {}, save: { dir: '', pattern: '' } })
    it('выбранный стиль уходит как params.preset, его поля в params не дублируются', () => {
      const d = selectPreset(ST, base(), 'watercolor')
      expect(d.values.style_lora_strength).toBe(ST.presets!.find((x) => x.id === 'watercolor')!.values.style_lora_strength)
      const r = buildRequest(ST, d)
      expect(r.params.preset).toBe('watercolor')
      for (const k of Object.keys(ST.presets![0]!.values)) expect(r.params[k]).toBeUndefined()
      expect(r.params.megapixels).toBeDefined() // поля, которых стиль не задаёт, остаются
    })
    it('правка поля из стиля снимает стиль: значения остаются обычными параметрами', () => {
      const d = editValue(ST, selectPreset(ST, base(), 'anime'), 'prompt', 'Make it blue')
      expect(d.preset).toBeNull()
      const r = buildRequest(ST, d)
      expect(r.params.preset).toBeUndefined()
      expect(r.params.prompt).toBe('Make it blue')
      expect(r.params.style_lora).toContain('Anime') // остальное из стиля осталось в полях и ушло как есть
    })
    it('правка чужого поля стиль не снимает', () => {
      expect(editValue(ST, selectPreset(ST, base(), 'anime'), 'megapixels', '1').preset).toBe('anime')
    })
    it('сравнение стилей: vary по id, поля стилей не уходят, вместо выбранного набора', () => {
      const ids = ST.presets!.map((x) => x.id)
      const d = setPresetVary(selectPreset(ST, base(), 'anime'), ids)
      expect(d.preset).toBeNull()
      const r = buildRequest(ST, d)
      expect(r.vary).toEqual({ param: 'preset', values: ids })
      expect(r.params.preset).toBeUndefined()
      expect(r.params.prompt).toBeUndefined()
      expect(presetKeys(ST, d)).toContain('style_lora')
    })
    it('оценка: «1 файл × 8 стилей = 8 шагов», а одного стиля в сравнении мало', () => {
      const ids = ST.presets!.map((x) => x.id)
      const r = buildRequest(ST, setPresetVary(base(), ids))
      expect(stepsFormula(ST, r, 8)).toBe('1 файл × 8 стилей = 8 шагов')
      expect(missingFields(ST, setPresetVary(base(), ['photo']))).toEqual(['Стиль: выбери хотя бы два'])
    })
    it('подпись стиля по id', () => {
      expect(presetLabel(ST, 'watercolor')).toBe('Акварель')
      expect(presetLabel(ST, 'nope')).toBeNull()
      expect(presetLabel(undefined, 'photo')).toBeNull()
    })
  })
})
