import { describe, expect, it } from 'vitest'
import type { Pipeline, Upload } from '@contract'
import { buildTasks } from '@tasks'
import banner from '@pipelines/brand-banner/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import krea from '@pipelines/krea2-i2i/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import upscale from '@pipelines/upscale/pipeline.json'
import video from '@pipelines/upscale-video/pipeline.json'
import { addFiles, fitFiles, goOf, lostFiles, mainFields, taskForFiles, type GoInput } from './job'

const P = [upscale, video, krea, scene, banner, film] as unknown as Pipeline[]
const { tasks } = buildTasks(P)
const by = (id: string) => P.find((p) => p.id === id)!
const up = (name: string, kind: 'image' | 'video' = 'image'): Upload => ({ name, original: name, bytes: 1, url: '', kind, width: null, height: null, seconds: null })

describe('файлы и задача', () => {
  it('лишние файлы не пропадают, а ждут: задача берёт столько, сколько умеет', () => {
    const three = [up('a'), up('b'), up('c')]
    expect(fitFiles(by('upscale'), three)).toEqual({ used: three, note: null })
    const one = fitFiles(by('product-scene'), three)
    expect(one.used.map((u) => u.name)).toEqual(['a'])
    expect(one.note).toBe('Берёт только один файл — первый из трёх.')
    expect(fitFiles(by('brand-banner'), [...three, up('d')]).note).toBe('Берёт не больше 3 файлов — первые 3 из 4.')
  })
  it('вид не тот — не берёт ничего и говорит, что нужно', () => {
    expect(fitFiles(by('upscale'), [up('a.mp4', 'video')])).toEqual({ used: [], note: 'Здесь нужна картинка, а лежит видео.' })
    expect(fitFiles(by('upscale-video'), [up('a.png')]).note).toBe('Здесь нужно видео, а лежит картинка.')
    expect(fitFiles(by('film'), [up('a.png')])).toEqual({ used: [], note: null })
  })
  it('новые файлы другого вида заменяют прежние, вперемешку — отказ словами', () => {
    expect(addFiles([up('a')], [up('b'), up('a')]).files.map((u) => u.name)).toEqual(['a', 'b'])
    const swapped = addFiles([up('a')], [up('v.mp4', 'video')])
    expect(swapped.files.map((u) => u.name)).toEqual(['v.mp4'])
    expect(swapped.note).toBe('Картинки убрал: картинки и видео вместе не считаются.')
    const mixed = addFiles([up('a')], [up('b'), up('v.mp4', 'video')])
    expect(mixed.files.map((u) => u.name)).toEqual(['a'])
    expect(mixed.error).toMatch(/что-то одно/)
  })
  it('файл бросили в неподходящую задачу — переходим в парную, а нет пары — в список', () => {
    expect(taskForFiles(tasks, P, 'upscale', 'video')).toBe('upscale-video')
    expect(taskForFiles(tasks, P, 'upscale-video', 'image')).toBe('upscale')
    expect(taskForFiles(tasks, P, 'restyle', 'image')).toBe('restyle')
    expect(taskForFiles(tasks, P, 'faces', 'video')).toBe('upscale-video') // для видео задача одна — она и есть ответ
    expect(taskForFiles(tasks, P, null, 'image')).toBe(null)
    expect(taskForFiles(tasks, P, null, 'video')).toBe('upscale-video')
  })
})

describe('какие поля видны сразу', () => {
  it('обязательные — сразу, остальное — в «Настройках»; подсказку стилей показывает окно стилей', () => {
    expect(mainFields(by('product-scene')).map((x) => x.name)).toEqual(['prompt'])
    expect(mainFields(by('film')).map((x) => x.name)).toEqual(['film'])
    expect(mainFields(by('krea2-i2i'))).toEqual([])
    expect(mainFields(by('upscale'))).toEqual([])
  })
  it('у картинки по тексту описание необязательно по договору, но спросить его надо сразу', () => {
    const p = { ...by('film'), params: [{ name: 'prompt', type: 'text', label: 'Что нарисовать', default: 'кот' }] } as unknown as Pipeline
    expect(mainFields(p).map((x) => x.name)).toEqual(['prompt'])
  })
})

describe('что не загрузилось', () => {
  it('называет файлы, а одну и ту же причину говорит один раз', () => {
    const why = 'Такое не беру.'
    expect(lostFiles([])).toBeNull()
    expect(lostFiles([{ name: 'a.txt', why }])).toBe('Не загрузился «a.txt». Такое не беру.')
    expect(lostFiles(['a', 'b', 'c', 'd', 'e'].map((name) => ({ name, why })))).toBe('Не загрузились «a», «b», «c» и ещё 2. Такое не беру.')
  })
})

describe('кнопка запуска', () => {
  const base: GoInput = { verb: 'Увеличить', broken: false, needs: 'image', files: 1, needStyle: false, missing: [], blocked: null, quoted: true, quoteError: null, price: '~36 с', over: false, sending: false, just: false, again: false }
  it('говорит, чего ждёт, — по порядку сверху вниз', () => {
    expect(goOf({ ...base, files: 0, broken: true })).toEqual({ label: 'Запустить не выйдет', enabled: false })
    expect(goOf({ ...base, files: 0 })).toEqual({ label: 'Добавь картинку', enabled: false })
    expect(goOf({ ...base, files: 0, needs: 'video' }).label).toBe('Добавь видео')
    expect(goOf({ ...base, needStyle: true }).label).toBe('Выбери стиль')
    expect(goOf({ ...base, missing: ['Сцена'] }).label).toBe('Заполни: Сцена')
    expect(goOf({ ...base, blocked: 'нет пайплайна' })).toEqual({ label: 'Запустить не выйдет', enabled: false })
    expect(goOf({ ...base, quoted: false })).toEqual({ label: 'Считаю цену…', enabled: false })
    expect(goOf({ ...base, quoted: false, quoteError: 'связь' })).toEqual({ label: 'Посчитать цену ещё раз', enabled: true, act: 'quote' })
  })
  it('готово — глагол и цена; дороже лимита — «Разрешить»; то же самое ещё раз — честно говорит', () => {
    expect(goOf(base)).toEqual({ label: 'Увеличить', price: '~36 с', enabled: true })
    expect(goOf({ ...base, needs: null, files: 0 }).enabled).toBe(true)
    expect(goOf({ ...base, over: true }).label).toBe('Разрешить и запустить')
    expect(goOf({ ...base, again: true }).label).toBe('Поставить ещё раз')
    expect(goOf({ ...base, over: true, again: true }).label).toBe('Поставить ещё раз') // дорогое уже стоит — не звать разрешить его снова
    expect(goOf({ ...base, again: true, just: true })).toEqual({ label: 'Поставлено', enabled: false }) // двойной щелчок второго не ставит
    expect(goOf({ ...base, sending: true })).toEqual({ label: 'Ставлю в очередь…', enabled: false })
  })
})
