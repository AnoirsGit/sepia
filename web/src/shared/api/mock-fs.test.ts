import { describe, expect, it } from 'vitest'
import { createMockApi } from './mock'

const fresh = () => createMockApi({ seedData: false, chaos: { died: 0, unknown: 0 } })

describe('подделка проводника', () => {
  it('корни: есть и rw, и ro', async () => {
    const roots = await fresh().fsRoots()
    expect(roots.map((r) => r.id)).toEqual(['outputs', 'work', 'photos', 'comfy'])
    expect(roots.find((r) => r.id === 'photos')!.mode).toBe('ro')
  })
  it('список: папки сверху, у папки число файлов, файлы — от новых к старым при sort=new', async () => {
    const api = fresh()
    const l = await api.fsList('photos', 'Лето 2026', 'new')
    expect(l.entries[0]).toMatchObject({ name: 'Море', kind: 'dir', media: 9 })
    const files = l.entries.filter((e) => e.kind !== 'dir')
    expect([...files].sort((a, b) => b.mtime.localeCompare(a.mtime)).map((e) => e.name)).toEqual(files.map((e) => e.name))
    expect(l.freeBytes).toBeGreaterThan(0)
  })
  it('те же отказы, что у сервера: «..», скрытое, нет такой папки, нет корня', async () => {
    const api = fresh()
    await expect(api.fsList('photos', '../x')).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.fsList('photos', '.ssh')).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.fsList('photos', 'нет')).rejects.toMatchObject({ error: 'not_found' })
    await expect(api.fsList('нет', '')).rejects.toMatchObject({ error: 'not_found' })
  })
  it('mkdir: в rw создаёт, в ro — read_only, мусор в имени — bad_params', async () => {
    const api = fresh()
    await api.fsMkdir('work', 'Новая/внутри')
    expect((await api.fsList('work', '')).entries.some((e) => e.name === 'Новая')).toBe(true)
    await expect(api.fsMkdir('photos', 'x')).rejects.toMatchObject({ error: 'read_only' })
    await expect(api.fsMkdir('work', 'a:b')).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.fsMkdir('work', '')).rejects.toMatchObject({ error: 'bad_params' })
  })
  it('места: избранное добавляется, дубль не плодится, удаляется; недавние — из save прошлых прогонов', async () => {
    const api = fresh()
    const a = await api.addPlace('work', 'Заказчик А', 'А')
    expect((await api.addPlace('work', 'Заказчик А', 'А2')).id).toBe(a.id)
    await expect(api.addPlace('work', 'нет-такой')).rejects.toMatchObject({ error: 'not_found' })
    await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png'], save: { root: 'work', dir: 'Заказчик Б' } })
    const p = await api.listPlaces()
    expect(p.favourites.map((f) => f.label)).toEqual(['А2'])
    expect(p.recent.map((r) => `${r.root}:${r.path}`)).toEqual(['work:Заказчик Б'])
    await api.deletePlace(a.id)
    expect((await api.listPlaces()).favourites).toEqual([])
  })
})

describe('подделка: fs-входы и save', () => {
  const base = { pipelineId: 'upscale', params: {} }
  it('папка в items раскрывается в файлы; число шагов — по файлам', async () => {
    const api = fresh()
    const q = await api.quote({ ...base, items: ['fs:photos/Лето 2026/Море'] })
    expect(q.steps).toBe(9)
    const plan = await api.planOutputs({ ...base, items: ['fs:photos/Видео/VID_0001.mp4', 'fs:photos/Лето 2026/Море'] })
    expect(plan.files).toHaveLength(10)
    expect(plan.files[0]!.path).toBe('VID_0001__upscale.png')
  })
  it('чужое и лишнее — отказ', async () => {
    const api = fresh()
    await expect(api.quote({ ...base, items: ['fs:нет/a.png'] })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...base, items: ['fs:photos/нет.png'] })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...base, items: ['fs:photos/../x.png'] })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...base, items: ['fs:photos'] })).rejects.toMatchObject({ error: 'bad_params' })
  })
  it('save.root: ro — отказ, rw — принято; onTaken=skip помечает занятое и не даёт -2', async () => {
    const api = fresh()
    await expect(api.planOutputs({ ...base, items: ['a.png'], save: { root: 'photos' } })).rejects.toMatchObject({ error: 'bad_params', message: expect.stringContaining('только для чтения') })
    await expect(api.planOutputs({ ...base, items: ['a.png'], save: { root: 'нет' } })).rejects.toMatchObject({ error: 'bad_params' })
    const ok = await api.planOutputs({ ...base, items: ['cat.png'], save: { root: 'work' } })
    expect(ok.rootId).toBe('work')
    const skip = await api.planOutputs({ ...base, items: ['cat.png'], save: { onTaken: 'skip' } })
    expect(skip.files[0]).toMatchObject({ path: 'cat__upscale.png', skip: true })
    const suffix = await api.planOutputs({ ...base, items: ['cat.png'] })
    expect(suffix.files[0]!.path).toBe('cat__upscale-2.png')
  })
  it('прогон с занятым именем при onTaken=skip: шаг skipped с причиной, прогон всё равно «готов»', async () => {
    const api = fresh()
    const run = await api.createRun({ ...base, items: ['cat.png', 'dog.png'], save: { onTaken: 'skip' } })
    for (let i = 0; i < 60; i++) api.tick()
    const d = await api.getRun(run.id)
    expect(d.steps.map((s) => s.status)).toEqual(['skipped', 'succeeded'])
    expect(d.steps[0]!.error).toMatch(/уже занято/)
    expect(d.run.status).toBe('succeeded')
    expect(d.run.doneSteps).toBe(2)
    expect(d.events.some((e) => e.type === 'step.skipped')).toBe(true)
  })
  it('вход fs: в ленте подписан именем файла', async () => {
    const api = fresh()
    const run = await api.createRun({ ...base, items: ['fs:photos/Видео/VID_0002.mp4'] })
    expect(run.itemNames['fs:photos/Видео/VID_0002.mp4']).toBe('VID_0002.mp4')
  })
})
