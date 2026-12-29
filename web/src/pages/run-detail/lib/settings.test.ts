import { describe, expect, it } from 'vitest'
import type { Pipeline, Run } from '@contract'
import upscale from '@pipelines/upscale/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import { runSettings } from './settings'

const run = (p: Partial<Run>): Run => ({ id: 'r', pipelineId: 'x', params: {}, items: [], itemNames: {}, vary: null, loras: [], nodes: {}, save: null, steps: 1, budgetCredits: 300, pauseSeconds: 0, ...p }) as unknown as Run
const get = (r: Run, p: unknown) => Object.fromEntries(runSettings(r, p as Pipeline | undefined).map((x) => [x.label, x.value]))

describe('настройки прогона', () => {
  it('файлы — человеческими именами, модель и сравнение — как под картинками', () => {
    const s = get(run({ pipelineId: 'upscale', items: ['uuid-1', 'uuid-2'], itemNames: { 'uuid-1': 'cafe.png', 'uuid-2': 'cat.png' }, vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } }), upscale)
    expect(s['Файлы']).toBe('cafe.png, cat.png')
    expect(s['Модель, сравнение']).toBe('×4, резкий; ×4, фото')
    expect(s['Пайплайн']).toBe('Апскейл')
  })
  it('сиды и подсказка; вход-файл поля — по имени', () => {
    const s = get(run({ pipelineId: 'product-scene', params: { image: 'uuid', prompt: 'белый мрамор' }, itemNames: { uuid: 'jar.png' }, items: [1, 2, 3] }), scene)
    expect(s['Сиды']).toBe('1, 2, 3')
    expect(Object.values(s)).toEqual(expect.arrayContaining(['белый мрамор', 'jar.png']))
  })
  it('описание JSON не вываливаем целиком', () => {
    const s = get(run({ pipelineId: 'film', params: { film: '{"film":1}' } }), film)
    expect(Object.values(s)).toContain('JSON, 10 знаков')
  })
  it('LoRA, правки нод, папка и имя файла, лимит и отдых карты — только если они были', () => {
    const s = get(run({ loras: [{ name: 'qwen/anime.safetensors', strength: 0.8 }], nodes: { 3: { steps: 8, cfg: 2 } }, save: { dir: 'клиент/баннеры', pattern: '{name}' }, pauseSeconds: 40 }), undefined)
    expect(s).toMatchObject({ LoRA: 'anime 0,8', 'Изменено в нодах': '2', Папка: 'клиент/баннеры', 'Имя файла': '{name}', 'Лимит цены': '5 мин карты', 'Отдых карты': '40 с' })
    const bare = get(run({}), undefined)
    expect(Object.keys(bare)).toEqual(['Пайплайн', 'Лимит цены'])
  })
  it('параметр, которого в описании уже нет, показываем под своим именем', () => {
    expect(get(run({ params: { old: 5 } }), upscale)['old']).toBe('5')
  })
})
