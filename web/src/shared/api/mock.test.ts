import { describe, expect, it } from 'vitest'
import { zipSync } from 'fflate'
import { createMockApi, paramsHash } from './mock'
import type { RunEvent } from '@contract'

const quiet = { died: 0, unknown: 0 }
const fresh = (o = {}) => createMockApi({ seedData: false, chaos: quiet, ...o })

describe('mock api', () => {
  it('создаёт прогон по файлам: сколько значений — столько шагов', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: { model: '4xLSDIR.pth' }, items: ['a.png', 'b.png', 'c.png'] })
    expect(run.status).toBe('queued')
    const d = await api.getRun(run.id)
    expect(d.steps).toHaveLength(3)
    expect(d.steps[0]!.idempotencyKey).toBe(`${run.id}:1`)
  })

  it('прогон доходит до «готово», шаги проходят pending → submitted → succeeded', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] })
    const seen = new Set<string>([(await api.getRun(run.id)).steps[0]!.status])
    for (let i = 0; i < 40; i++) {
      api.tick()
      seen.add((await api.getRun(run.id)).steps[0]!.status)
    }
    expect([...seen]).toEqual(expect.arrayContaining(['pending', 'submitted', 'succeeded']))
    const d = await api.getRun(run.id)
    expect(d.run.status).toBe('succeeded')
    expect(d.steps.every((s) => s.result)).toBe(true)
  })

  it('«Стоп»: cancelling, затем cancelled; готовые шаги остаются', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: Array.from({ length: 10 }, (_, i) => `${i}.png`) })
    for (let i = 0; i < 12; i++) api.tick()
    const r = await api.cancelRun(run.id)
    expect(r.status).toBe('cancelling')
    api.tick()
    const d = await api.getRun(run.id)
    expect(d.run.status).toBe('cancelled')
    expect(d.steps.some((s) => s.status === 'cancelled')).toBe(true)
  })

  it('цена выше бюджета — ждёт согласия; чужой хэш отвергается, свой принимается', async () => {
    const api = fresh()
    const req = { pipelineId: 'product-scene', params: { image: 'x.png', prompt: 'p' }, items: [1, 2, 3, 4, 5, 6, 7, 8] }
    const q = await api.quote(req)
    expect(q.credits).toBe(400)
    const run = await api.createRun(req)
    expect(run.status).toBe('waiting_approval')
    await expect(api.approveRun(run.id, 'deadbeef')).rejects.toMatchObject({ error: 'approval_mismatch' })
    expect((await api.approveRun(run.id, q.paramsHash)).status).toBe('queued')
  })

  it('хэш согласия меняется вместе с параметрами', () => {
    const a = paramsHash({ pipelineId: 'p', params: { prompt: 'a' }, items: [1] })
    expect(paramsHash({ pipelineId: 'p', params: { prompt: 'b' }, items: [1] })).not.toBe(a)
    expect(paramsHash({ pipelineId: 'p', params: { prompt: 'a' }, items: [1, 2] })).not.toBe(a)
  })

  it('subscribe отдаёт события после afterId и догоняет после обрыва без пропусков и повторов', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] })
    const got: RunEvent[] = []
    const off = api.subscribe(run.id, 0, (e) => got.push(e))
    await Promise.resolve()
    expect(got.map((e) => e.type)).toEqual(['run.queued'])
    api.setStreamUp(false)
    for (let i = 0; i < 6; i++) api.tick()
    const before = got.length
    api.setStreamUp(true)
    expect(got.length).toBeGreaterThan(before)
    const ids = got.map((e) => e.id)
    expect(ids).toEqual([...ids].sort((x, y) => x - y))
    expect(new Set(ids).size).toBe(ids.length)
    off()
    // afterId честно режет: с последним id не приходит ничего старого
    const later: RunEvent[] = []
    api.subscribe(run.id, ids.at(-1)!, (e) => later.push(e))
    await Promise.resolve()
    expect(later).toHaveLength(0)
  })

  it('иногда воркер умирает и ответ теряется — и то и другое видно в событиях, прогон всё равно кончается', async () => {
    const api = createMockApi({ seedData: false, seed: 3, chaos: { died: 0.4, unknown: 0.4 } })
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: Array.from({ length: 10 }, (_, i) => `${i}.png`) })
    for (let i = 0; i < 400; i++) api.tick()
    const d = await api.getRun(run.id)
    const types = d.events.map((e) => e.type)
    expect(types).toContain('run.reclaimed')
    expect(types).toContain('step.unknown')
    expect(types).toContain('step.reconciled')
    expect(d.run.status).toBe('succeeded')
    // правило 1: ни один шаг не отправлен дважды
    expect(types.filter((t) => t === 'step.submitted').length).toBe(10)
  })

  it('upload: картинка — одна запись, zip — по записи на каждую картинку', async () => {
    const api = fresh()
    const png = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })
    expect(await api.upload(png, 'one.png')).toHaveLength(1)
    const zip = zipSync({ 'a.png': new Uint8Array([1]), 'dir/b.jpg': new Uint8Array([2]), 'notes.txt': new Uint8Array([3]) })
    const out = await api.upload(new Blob([zip.slice().buffer], { type: 'application/zip' }), 'pack.zip')
    expect(out.map((u) => u.name).sort()).toEqual(['a.png', 'b.jpg'])
    await expect(api.upload(new Blob(['x']), 'readme.txt')).rejects.toMatchObject({ error: 'bad_params' })
  })

  it('сид-данные: один идёт, есть очередь, ожидание согласия, готовые и упавшие', async () => {
    const api = createMockApi({ chaos: quiet })
    const st = (await api.listRuns()).map((r) => r.status)
    for (const s of ['running', 'queued', 'waiting_approval', 'succeeded', 'failed', 'cancelled']) expect(st).toContain(s)
    expect(st.filter((s) => s === 'running')).toHaveLength(2) // идущий и «замороженный» с шагом unknown
  })
})

describe('новые состояния и контракт', () => {
  it('doneSteps растёт вместе с шагами, step.progress не сохраняется в событиях', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png'] })
    for (let i = 0; i < 6; i++) api.tick()
    const d = await api.getRun(run.id)
    expect(d.run.doneSteps).toBe(d.steps.filter((s) => s.status === 'succeeded').length)
    expect(d.run.doneSteps).toBeGreaterThan(0)
    expect(d.events.some((e) => e.type === 'step.progress')).toBe(false)
  })
  it('subscribe сообщает onState при обрыве и возврате', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png'] })
    const states: string[] = []
    api.subscribe(run.id, 0, () => {}, (s) => states.push(s))
    api.setStreamUp(false); api.setStreamUp(true)
    expect(states).toEqual(['open', 'reconnecting', 'open'])
  })
  it('сид: некому взять, unknown и «готово частично» всегда на месте и воркер их не трогает', async () => {
    const api = createMockApi({ chaos: quiet })
    for (let i = 0; i < 30; i++) api.tick()
    const runs = await api.listRuns()
    expect(runs.find((r) => r.error?.includes('некому взять'))?.status).toBe('queued')
    const unk = runs.find((r) => r.status === 'running' && r.pipelineId === 'product-scene')!
    expect((await api.getRun(unk.id)).steps.some((s) => s.status === 'unknown')).toBe(true)
    expect(runs.some((r) => r.status === 'failed' && r.doneSteps === 4 && r.steps === 5)).toBe(true)
  })
  it('плохой архив: пустой и больше 500 файлов', async () => {
    const api = fresh()
    const zip = (n: number) => zipSync(Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}.png`, new Uint8Array([1])])))
    await expect(api.upload(new Blob([zipSync({ 'a.txt': new Uint8Array([1]) }).slice().buffer]), 'x.zip')).rejects.toMatchObject({ message: expect.stringContaining('нет картинок') })
    await expect(api.upload(new Blob([zip(501).slice().buffer]), 'big.zip')).rejects.toMatchObject({ message: expect.stringContaining('больше 500') })
  })
})
