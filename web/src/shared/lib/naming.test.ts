import { describe, expect, it } from 'vitest'
import { NamingError, cleanDir, defaultPattern, planNames } from './naming'

const now = new Date(2026, 10, 30, 14, 5)
const upscale = { id: 'upscale', kind: 'image' as const }
const video = { id: 'upscale-video', kind: 'video' as const }
const plan = (over: Partial<Parameters<typeof planNames>[0]> & { items: Array<string | number> }) =>
  planNames({ req: { pipelineId: 'upscale', params: {} }, pipeline: upscale, taken: [], now, run: 'a1b2c3', ...over })

describe('шаблон по умолчанию', () => {
  it('со сравнением — по варианту, без — по пайплайну', () => {
    expect(defaultPattern(true)).toBe('{name}__{variant}')
    expect(defaultPattern(false)).toBe('{name}__{pipeline}')
  })
})

describe('имена результатов', () => {
  it('сравнение: файлы × значения, расширение по виду пайплайна', () => {
    const r = plan({ items: ['cat.png'], req: { pipelineId: 'upscale', params: {}, vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } } })
    expect(r.files.map((f) => f.path)).toEqual(['cat__4x-UltraSharp.png', 'cat__4xLSDIR.png'])
    expect(plan({ items: ['a.mov'], pipeline: video }).files[0]!.path).toBe('a__upscale-video.mp4')
  })
  it('без сравнения — {name}__{pipeline}', () => {
    expect(plan({ items: ['cat.png'] }).files[0]!.path).toBe('cat__upscale.png')
  })
  it('подстановки и папка', () => {
    const r = plan({ items: ['cat.png', 'dog.png'], req: { pipelineId: 'upscale', params: {}, save: { dir: 'клиент/баннеры', pattern: '{date}_{time}_{run}_{seq}_{name}' } } })
    expect(r.files.map((f) => f.path)).toEqual(['клиент/баннеры/2026-11-30_14-05_a1b2c3_1_cat.png', 'клиент/баннеры/2026-11-30_14-05_a1b2c3_2_dog.png'])
  })
  it('занятое не затираем: -2, -3, и это предупреждение; одинаковые имена внутри прогона — тоже', () => {
    const r = plan({ items: ['cat.png', 'cat.png', 'cat.png'], taken: ['cat__upscale.png'] })
    expect(r.files.map((f) => f.path)).toEqual(['cat__upscale-2.png', 'cat__upscale-3.png', 'cat__upscale-4.png'])
    expect(r.warnings[0]).toBe('имя занято, будет cat__upscale-2.png')
  })
  it('занятость считается по полному пути: в другой папке имя свободно', () => {
    const r = plan({ items: ['cat.png'], taken: ['cat__upscale.png'], req: { pipelineId: 'upscale', params: {}, save: { dir: 'x' } } })
    expect(r.files[0]!.path).toBe('x/cat__upscale.png')
    expect(r.warnings).toEqual([])
  })
  it('сид вместо файла', () => {
    expect(plan({ items: [42], req: { pipelineId: 'upscale', params: {}, save: { pattern: '{name}' } } }).files[0]!.path).toBe('seed-42.png')
  })
  it('значение параметра не выводит имя из папки', () => {
    const r = plan({ items: ['cat.png'], req: { pipelineId: 'upscale', params: {}, vary: { param: 'model', values: ['../evil'] } } })
    expect(r.files[0]!.path).not.toContain('/')
  })
})

describe('ошибки', () => {
  const err = (f: () => unknown) => { try { f() } catch (e) { return e as NamingError } }
  it('.. и «/» в начале — ошибка папки', () => {
    expect(err(() => cleanDir('a/../b'))?.field).toBe('dir')
    expect(err(() => cleanDir('/etc'))?.field).toBe('dir')
    expect(cleanDir(' клиент//баннеры/ ')).toBe('клиент/баннеры')
    expect(cleanDir(undefined)).toBe('')
  })
  it('неизвестная подстановка, «/» и пустое имя — ошибки шаблона', () => {
    const save = (pattern: string) => () => plan({ items: ['a.png'], req: { pipelineId: 'upscale', params: {}, save: { pattern } } })
    expect(err(save('{nope}'))?.message).toContain('{nope}')
    expect(err(save('{nope}'))?.field).toBe('pattern')
    expect(err(save('a/b'))?.field).toBe('pattern')
    expect(err(save('{name'))?.field).toBe('pattern')
    expect(err(save('{variant}'))?.message).toContain('пустым')
  })
})
