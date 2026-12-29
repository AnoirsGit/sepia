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

  it('готовое можно отдать дальше: файл прогона принимается входом `fs:`, а превью — он сам', async () => {
    const api = fresh()
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['a.png'] })
    for (let i = 0; i < 40; i++) api.tick()
    const r = (await api.getRun(run.id)).steps[0]!.result!
    const next = await api.createRun({ pipelineId: 'upscale', params: {}, items: [`fs:outputs/${r.path}`] })
    expect(next.items).toEqual([`fs:outputs/${r.path}`])
    expect(api.fsThumbUrl('outputs', r.path)).toBe(r.url)
    await expect(api.createRun({ pipelineId: 'upscale', params: {}, items: ['fs:outputs/нет такого.png'] })).rejects.toThrow('нет')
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

  it('вопрос о цене несёт отпечаток оценки — и у сравнения моделей тоже', async () => {
    const api = fresh()
    const req = { pipelineId: 'upscale', params: {}, items: Array.from({ length: 40 }, (_, i) => `${i}.png`), vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } }
    const q = await api.quote(req)
    const run = await api.createRun(req)
    expect(run.status).toBe('waiting_approval')
    expect((await api.getRun(run.id)).events.at(-1)!.payload).toMatchObject({ credits: q.credits, paramsHash: q.paramsHash })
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
    expect(st.filter((s) => s === 'running')).toHaveLength(1) // карта одна — активный прогон один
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
  it('сид: unknown и «готово частично» всегда на месте и воркер их не трогает', async () => {
    const api = createMockApi({ chaos: quiet })
    for (let i = 0; i < 30; i++) api.tick()
    const runs = await api.listRuns()
    // Сервер не оставляет в очереди прогон с ошибкой: провал — всегда `failed`. Подделка не должна выдумывать обратное.
    expect(runs.filter((r) => r.status === 'queued' && r.error)).toEqual([])
    // прогон с шагом unknown остановлен до ручной проверки: он не «идёт», хотя шаг остался неизвестным
    const unk = runs.find((r) => r.status === 'failed' && r.pipelineId === 'product-scene')!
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

describe('сравнение вариантов в подделке', () => {
  const models = ['4x-UltraSharp.pth', '4xLSDIR.pth']
  it('оценка и шаги считаются «файлы × значения», seq = i × значений + v + 1', async () => {
    const api = fresh()
    const req = { pipelineId: 'upscale', params: {}, items: ['a.png', 'b.png', 'c.png'], vary: { param: 'model', values: models } }
    const q = await api.quote(req)
    expect(q.steps).toBe(6)
    expect(q.seconds).toBe(6 * 8)
    const run = await api.createRun(req)
    expect(run.steps).toBe(6)
    expect(run.vary).toEqual(req.vary)
    const d = await api.getRun(run.id)
    expect(d.steps.map((s) => [s.seq, s.item, s.variant])).toEqual([
      [1, 'a.png', models[0]], [2, 'a.png', models[1]], [3, 'b.png', models[0]], [4, 'b.png', models[1]], [5, 'c.png', models[0]], [6, 'c.png', models[1]],
    ])
  })
  it('согласие привязано и к vary: другие значения — другой хэш', async () => {
    const api = fresh()
    const base = { pipelineId: 'upscale', params: {}, items: ['a.png'] }
    const q1 = await api.quote({ ...base, vary: { param: 'model', values: models } })
    const q2 = await api.quote({ ...base, vary: { param: 'model', values: [models[0]!] } })
    expect(q1.paramsHash).not.toBe(q2.paramsHash)
  })
  it('сравнивать нельзя то, чего нет в описании', async () => {
    await expect(fresh().quote({ pipelineId: 'upscale', params: {}, items: ['a.png'], vary: { param: 'nope', values: [1] } })).rejects.toMatchObject({ error: 'bad_params' })
  })
  it('сид-данные: готовые сравнения картинок (2×4) и видео (1×2) с настоящими демо-файлами и разными результатами', async () => {
    const api = createMockApi({ chaos: quiet })
    const runs = await api.listRuns()
    const img = runs.find((r) => r.pipelineId === 'upscale' && r.vary && r.status === 'succeeded')!
    const vid = runs.find((r) => r.pipelineId === 'upscale-video' && r.vary)!
    expect(img.status).toBe('succeeded'); expect(img.steps).toBe(8); expect(img.doneSteps).toBe(8)
    expect(vid.steps).toBe(2)
    const d = await api.getRun(img.id)
    const urls = d.steps.filter((s) => s.item === 'fractal.png').map((s) => s.result!.url)
    expect(new Set(urls).size).toBe(4)
    expect(urls.every((u) => u.startsWith('/demo/'))).toBe(true)
    expect(d.steps[0]!.result).toMatchObject({ kind: 'image', width: 768, height: 768 })
    expect((await api.getRun(vid.id)).steps[0]!.result).toMatchObject({ kind: 'video', width: 640 })
    expect(api.originalUrl('fractal.png')).toBe('/demo/fractal-orig.png')
  })
  it('видео принимается при загрузке и получает вид video', async () => {
    const up = await fresh().upload(new Blob(['x'], { type: 'video/mp4' }), 'clip.mp4')
    expect(up[0]).toMatchObject({ kind: 'video', name: 'clip.mp4' })
  })
})

describe('папка и имена результатов в подделке', () => {
  it('planOutputs: по умолчанию, с папкой, с занятым именем, с ошибками по-русски', async () => {
    const api = createMockApi({ chaos: quiet })
    expect((await api.listOutputDirs()).dirs.length).toBeGreaterThan(2)
    const base = { pipelineId: 'upscale', params: {}, items: ['cat.png'] }
    const free = await api.planOutputs({ ...base, vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } })
    // cat__4x-UltraSharp.png «уже лежит» в корне — первое имя получает -2
    expect(free.files.map((f) => f.path)).toEqual(['cat__4x-UltraSharp-2.png', 'cat__4xLSDIR.png'])
    expect(free.warnings).toEqual(['имя занято, будет cat__4x-UltraSharp-2.png'])
    const inDir = await api.planOutputs({ ...base, save: { dir: 'тесты', pattern: '{date}_{name}' } })
    expect(inDir.files[0]!.path).toMatch(/^тесты\/\d{4}-\d\d-\d\d_cat\.png$/)
    await expect(api.planOutputs({ ...base, save: { dir: '../x' } })).rejects.toMatchObject({ error: 'bad_params', message: expect.stringContaining('Папка') })
    await expect(api.planOutputs({ ...base, save: { pattern: '{что}' } })).rejects.toMatchObject({ error: 'bad_params', message: expect.stringContaining('Шаблон') })
  })
  it('createRun хранит save, результаты получают path; занятое следующий прогон обходит', async () => {
    const api = createMockApi({ seedData: false, chaos: quiet })
    const req = { pipelineId: 'upscale', params: {}, items: ['a.png'], save: { dir: 'x', pattern: '{name}' } }
    const r1 = await api.createRun(req)
    expect(r1.save).toEqual(req.save)
    for (let i = 0; i < 12; i++) api.tick()
    expect((await api.getRun(r1.id)).steps[0]!.result!.path).toBe('x/a.png')
    expect((await api.planOutputs(req)).files[0]!.path).toBe('x/a-2.png')
  })
  it('resultsFor: ролик из двух разных прогонов', async () => {
    const api = createMockApi({ chaos: quiet })
    const res = await api.resultsFor('clip.mp4')
    expect(new Set(res.map((r) => r.run.id)).size).toBe(2)
    expect(res.length).toBe(3)
    expect(res.every((r) => r.step.result!.kind === 'video')).toBe(true)
  })
})

describe('стили в подделке', () => {
  it('сравнение стилей: шаги по стилям, неизвестный стиль — bad_params; сид-данные: 1 × 8 с настоящими файлами', async () => {
    const api = createMockApi({ chaos: quiet })
    const ids = ['photo', 'anime', 'watercolor']
    const req = { pipelineId: 'style-edit', params: {}, items: ['portrait.png'], vary: { param: 'preset', values: ids } }
    expect((await api.quote(req)).steps).toBe(3)
    expect((await api.planOutputs(req)).files.map((f) => f.path)).toEqual(['portrait__photo-2.png', 'portrait__anime-2.png', 'portrait__watercolor-2.png']) // первые имена заняты готовым прогоном
    await expect(api.quote({ ...req, vary: { param: 'preset', values: ['nope'] } })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...req, vary: undefined, params: { preset: 'nope' } })).rejects.toMatchObject({ error: 'bad_params' })
    const res = await api.resultsFor('portrait.png')
    expect(res).toHaveLength(8)
    expect(new Set(res.map((r) => r.step.result!.url)).size).toBe(8)
  })
})

describe('лента в подделке', () => {
  it('recentRuns: свежие сверху, с шагами, без событий; идущий и очередь тоже; имена файлов', async () => {
    const api = createMockApi({ chaos: quiet })
    const feed = await api.recentRuns(50)
    const times = feed.map((d) => d.run.createdAt)
    expect(times).toEqual([...times].sort().reverse())
    expect(feed.every((d) => d.events.length === 0)).toBe(true)
    expect(feed.some((d) => d.run.status === 'running')).toBe(true)
    expect(feed.some((d) => d.run.status === 'queued')).toBe(true)
    expect(feed.find((d) => d.run.status === 'running')!.steps.length).toBe(8)
    expect(feed[0]!.run.itemNames).toBeDefined()
    expect((await api.recentRuns(3))).toHaveLength(3)
  })
  it('itemNames: имя загруженного файла как есть, видно в ответе createRun', async () => {
    const api = createMockApi({ seedData: false, chaos: quiet })
    const run = await api.createRun({ pipelineId: 'upscale', params: {}, items: ['cafe.png'] })
    expect(run.itemNames).toEqual({ 'cafe.png': 'cafe.png' })
  })
})

describe('отметки и убрать из ленты', () => {
  it('starStep ставит и снимает отметку, hideRun убирает прогон из ленты и списка', async () => {
    const api = createMockApi({ chaos: quiet })
    const styleRun = (await api.listRuns()).find((r) => r.pipelineId === 'style-edit' && r.status === 'succeeded')!
    const starred = async () => (await api.getRun(styleRun.id)).steps.filter((s) => s.starred).map((s) => s.seq)
    expect(await starred()).toEqual([2, 5])
    await api.starStep(styleRun.id, 3, true); await api.starStep(styleRun.id, 2, false)
    expect(await starred()).toEqual([3, 5])
    await api.hideRun(styleRun.id)
    expect((await api.listRuns()).some((r) => r.id === styleRun.id)).toBe(false)
    expect((await api.recentRuns(100)).some((d) => d.run.id === styleRun.id)).toBe(false)
    expect(api.zipUrl('r1')).toContain('r1')
    expect(api.zipUrl('r1', true)).toContain('starred=1')
  })
})

describe('семейство LoRA в подделке', () => {
  it('семейства из пайплайнов; выбор вручную переносит файл между списками, снятие возвращает папку', async () => {
    const api = fresh()
    expect((await api.loraFamilies()).map((f) => f.label)).toEqual(['Krea 2', 'Qwen'])
    const name = 'qwen/watercolor-soft.safetensors'
    const f = await api.setLoraFamily(name, 'krea2')
    expect([f.family, f.familySource]).toEqual(['krea2', 'manual'])
    expect((await api.listLoras('krea2')).map((l) => l.name)).toContain(name)
    expect((await api.listLoras('qwen')).map((l) => l.name)).not.toContain(name)
    expect((await api.listLoras()).length).toBe(10)
    await expect(api.setLoraFamily(name, 'flux')).rejects.toMatchObject({ error: 'bad_params' })
    expect(await api.setLoraFamily(name, null)).toMatchObject({ family: 'qwen', familySource: 'folder' })
  })
})

describe('ноды графа в подделке', () => {
  it('входы по смыслу; «всё остальное» — по запросу; правки проверяются и попадают в прогон', async () => {
    const api = fresh()
    const r = await api.getNodes('style-edit')
    expect(r.groups.map((g) => g.id)).toEqual(['models', 'lora', 'sampler', 'size', 'prompts'])
    expect((await api.getNodes('style-edit', true)).groups.at(-1)!.id).toBe('other')
    expect((await api.getNodes('upscale')).groups).toEqual([])
    await expect(api.getNodes('нет')).rejects.toMatchObject({ error: 'not_found' })
    const base = { pipelineId: 'style-edit', params: {}, items: ['a.png'] }
    const ok = { ...base, nodes: { 21: { steps: 6 }, 2: { strength_model: 0 } } }
    const q = await api.quote(ok)
    expect(q.paramsHash).not.toBe((await api.quote(base)).paramsHash)
    await expect(api.quote({ ...base, nodes: { 999: { steps: 1 } } })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...base, nodes: { 21: { seed: 1 } } })).rejects.toMatchObject({ message: expect.stringContaining('уже задаёт параметр') })
    await expect(api.quote({ ...base, nodes: { 21: { sampler_name: 'нет' } } })).rejects.toMatchObject({ error: 'bad_params' })
    const run = await api.createRun(ok)
    expect(run.nodes).toEqual(ok.nodes)
  })
})

describe('модели в подделке', () => {
  it('список по видам; семейство вручную и снятие; запрос со сравнением моделей проходит', async () => {
    const api = fresh()
    expect((await api.listModels('vae')).map((m) => m.name)).toEqual(['qwen_image_vae.safetensors', 'wan_2.1_vae.safetensors'])
    expect((await api.listModels('diffusion', 'krea2')).map((m) => m.name)).toEqual(['krea2_turbo_int8_convrot.safetensors', 'krea2/krea2_pn_fp8.safetensors']) // корень — по имени файла
    const name = 'krea2_turbo_int8_convrot.safetensors'
    expect(await api.setModelFamily('diffusion', name, 'krea2')).toMatchObject({ family: 'krea2', familySource: 'manual' })
    expect((await api.listModels('diffusion', 'krea2')).length).toBe(2)
    expect(await api.setModelFamily('diffusion', name, null)).toMatchObject({ family: 'krea2', familySource: 'name' })
    await expect(api.setModelFamily('vae', name, 'krea2')).rejects.toMatchObject({ error: 'not_found' })
    await expect(api.setModelFamily('diffusion', name, 'flux')).rejects.toMatchObject({ error: 'bad_params' })
    const q = await api.quote({ pipelineId: 'krea2-i2i', params: {}, items: ['a.png'], vary: { param: 'model', values: [name, 'krea2/krea2_pn_fp8.safetensors'] } })
    expect(q.steps).toBe(2)
  })
})

describe('LoRA в подделке', () => {
  it('список по семейству; загрузка только .safetensors; ссылка — файл появляется позже; запрос проверяет LoRA', async () => {
    const api = createMockApi({ chaos: quiet })
    const q = await api.listLoras('qwen')
    expect(q.length).toBeGreaterThan(1)
    expect(q.every((l) => l.family === 'qwen')).toBe(true)
    await expect(api.uploadLora(new Blob(['x']), 'bad.ckpt', 'qwen')).rejects.toMatchObject({ error: 'bad_params', message: expect.stringContaining('safetensors') })
    const up = await api.uploadLora(new Blob(['xxxx']), 'mine.safetensors', 'qwen')
    expect(up).toMatchObject({ name: 'qwen/mine.safetensors', bytes: 4 })
    await expect(api.fetchLora('https://evil.example/a.safetensors', 'qwen')).rejects.toMatchObject({ error: 'bad_params' })
    const f = await api.fetchLora('https://huggingface.co/x/y/resolve/main/cool.safetensors?download=1', 'qwen')
    expect(f).toEqual({ accepted: true, name: 'qwen/cool.safetensors' })
    const ok = { pipelineId: 'style-edit', params: {}, items: ['a.png'], loras: [{ name: 'qwen/mine.safetensors', strength: 0.8 }] }
    const run = await api.createRun(ok)
    expect(run.loras).toEqual(ok.loras)
    await expect(api.quote({ ...ok, loras: [{ name: 'qwen/mine.safetensors', strength: 3 }] })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...ok, loras: [{ name: 'krea2/film-grain.safetensors', strength: 1 }] })).rejects.toMatchObject({ error: 'bad_params' })
    await expect(api.quote({ ...ok, pipelineId: 'upscale', loras: ok.loras })).rejects.toMatchObject({ error: 'bad_params' })
    expect((await api.quote(ok)).paramsHash).not.toBe((await api.quote({ ...ok, loras: [] })).paramsHash)
  }, 10000)
})
