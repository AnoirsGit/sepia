import { describe, expect, it } from 'vitest'
import type { Pipeline, Run, RunDetail, Step } from '@contract'
import { buildTasks } from '@tasks'
import krea from '@pipelines/krea2-i2i/pipeline.json'
import kreaFace from '@pipelines/krea2-face/pipeline.json'
import film from '@pipelines/film/pipeline.json'
import product from '@pipelines/product-scene/pipeline.json'
import style from '@pipelines/style-edit/pipeline.json'
import upscale from '@pipelines/upscale/pipeline.json'
import type { LbCandidate } from '../model/store'
import { comfyInfo, factRows, findStep, nextTasks, stepInfo } from './stepInfo'

const P = [krea, kreaFace, film, product, style, upscale] as unknown as Pipeline[]
const by = (id: string) => P.find((p) => p.id === id)!
const { tasks } = buildTasks(P, { upscale: [{ name: '4x-UltraSharp.pth' }, { name: '4xLSDIR.pth' }] as never })

const run = (pipelineId: string, over: Partial<Run> = {}): Run => ({
  id: 'run_1', pipelineId, status: 'succeeded', params: {}, items: ['a.png'], vary: null, loras: [], nodes: {}, itemNames: {}, save: null, steps: 1, doneSteps: 1,
  budgetCredits: 300, spentCredits: 0, pauseSeconds: 0, attempt: 1, reclaims: 0, cancelRequested: false, error: null, position: null, reason: null,
  createdAt: '2026-12-29T10:00:00Z', updatedAt: '2026-12-29T10:00:00Z', ...over,
})
const step = (over: Partial<Step> = {}): Step => ({
  runId: 'run_1', seq: 1, kind: 'generate', status: 'succeeded', idempotencyKey: 'run_1:1', providerJobId: null, item: 'a.png', variant: null, error: null, failure: null,
  updatedAt: '2026-12-29T10:01:00Z', starred: false,
  result: { url: '/f/a__x.png', path: 'проба/a__x.png', gpuSeconds: 6, kind: 'image', width: 2048, height: 2048, seconds: null, bytes: 1000 }, ...over,
})
const row = (rows: Array<{ label: string; value: string }>, label: string) => rows.find((r) => r.label === label)?.value

describe('файл самого ComfyUI', () => {
  it('модель, LoRA, сид и шаги — из графа внутри файла', () => {
    const i = comfyInfo('портреты/a.png', 'image', { hasGraph: true, model: 'Flux/krea.safetensors', loras: [{ name: 'x/soft.safetensors', strength: 0.8 }, { name: 'bare.pt' }], seed: 7, steps: 20 })
    expect(i.model).toBe('krea')
    expect(i.loras).toEqual([{ label: 'soft', value: '0,8' }, { label: 'bare', value: '' }])
    expect(row(i.params, 'Сид')).toBe('7')
    expect(row(i.params, 'Шаги')).toBe('20')
  })
  it('сведений нет или ещё не пришли — файл всё равно можно отдать дальше', () => {
    const i = comfyInfo('a.png', 'image', null)
    expect([i.model, i.params, i.loras]).toEqual([null, [], []])
    expect(nextTasks(tasks, P, i.file).map((t) => t.to)).toContain('/?task=upscale&pc=comfy%2Fa.png&kind=image')
  })
})

describe('чем сделано', () => {
  it('апскейл: задача словом, модель — тем же именем, что под картинкой, и её файл', () => {
    const i = stepInfo(run('upscale', { params: { model: '4x-UltraSharp.pth' } }), step(), by('upscale'), tasks)
    expect(i.task).toBe('Увеличить')
    expect(i.model).toBe('×4, резкий')
    expect(i.style).toBeNull()
    expect(i.texts).toEqual([])
    expect(i.source).toBe('a.png')
    expect(i.file).toEqual({ root: 'outputs', path: 'проба/a__x.png', kind: 'image' })
  })
  it('сравнение моделей: модель берётся у шага, а не у прогона', () => {
    const i = stepInfo(run('upscale', { vary: { param: 'model', values: ['4x-UltraSharp.pth', '4xLSDIR.pth'] } }), step({ variant: '4xLSDIR.pth' }), by('upscale'), tasks)
    expect(i.model).toBe('×4, фото')
  })
  it('модели нет в каталоге (файл удалили) — имя файла, а не чужая строка', () => {
    expect(stepInfo(run('upscale', { params: { model: 'x4/unknown-net.pth' } }), step(), by('upscale'), tasks).model).toBe('unknown-net')
  })
  it('стиль: подпись набора, его подсказка, LoRA с силой, «насколько менять» — подписью поля', () => {
    const i = stepInfo(run('krea2-i2i', { vary: { param: 'preset', values: ['watercolor'] } }), step({ variant: 'watercolor' }), by('krea2-i2i'), tasks)
    expect(i.task).toBe('Перерисовать')
    expect(i.model).toBe('Krea 2 · PN')
    expect(i.style).toBe('Акварель')
    expect(i.loras).toEqual([{ label: 'krea2_softwatercolor', value: '1' }])
    expect(row(i.params, 'Насколько менять')).toBe('0,5')
    expect(row(i.params, 'Сила стилевой LoRA')).toBeUndefined() // сила уже стоит у самой LoRA
    expect(i.texts.map((t) => t.label)).toEqual(['Что должно получиться']) // «Чего не надо» не трогали — не показываем
    expect(i.texts[0]!.text).toContain('watercolor')
  })
  it('второй текст («чего не надо») приходит вместе со стилем — показываем, только если его писал человек', () => {
    const vary = { param: 'preset', values: ['watercolor'] }
    const labels = (params: Run['params']) => stepInfo(run('style-edit', { params, vary }), step({ variant: 'watercolor' }), by('style-edit'), tasks).texts.map((t) => t.label)
    expect(labels({})).toEqual(['Во что превратить'])
    expect(labels({ negative: 'blur' })).toEqual(['Во что превратить', 'Чего не надо'])
  })
  it('LoRA с силой 0 не участвовала — её и нет; своё значение силы в сравнении видно всегда', () => {
    const off = stepInfo(run('style-edit'), step(), by('style-edit'), tasks)
    expect(off.loras).toEqual([])
    expect(row(off.params, 'Реалистичная кожа (LoRA)')).toBeUndefined()
    const vary = stepInfo(run('style-edit', { vary: { param: 'style_lora_strength', values: ['0', '0.8'] } }), step({ variant: '0.8' }), by('style-edit'), tasks)
    expect(row(vary.params, 'Сила стилевой LoRA')).toBe('0,8')
  })
  it('свои LoRA, правки в нодах, тронутые настройки и сид', () => {
    const i = stepInfo(run('krea2-i2i', { params: { steps: 14, seed: 7, megapixels: '1.5', negative: 'blur' }, loras: [{ name: 'krea2/film-grain.safetensors', strength: 0.8 }], nodes: { 3: { cfg: 2, eta: 1 } } }), step(), by('krea2-i2i'), tasks)
    expect(i.loras).toEqual([{ label: 'film-grain', value: '0,8' }])
    expect(row(i.params, 'Шаги')).toBe('14')
    expect(row(i.params, 'Сид')).toBe('7')
    expect(row(i.params, 'Размер работы')).toBeUndefined() // как по умолчанию
    expect(row(i.params, 'Изменено в нодах')).toBe('2')
    expect(i.texts.map((t) => t.label)).toEqual(['Что должно получиться', 'Чего не надо'])
  })
  it('галочка модели — словами', () => {
    const i = stepInfo(run('krea2-face'), step(), by('krea2-face'), tasks)
    expect(i.task).toBe('Перерисовать')
    expect(row(i.params, 'Доводить лица')).toBe('да')
  })
  it('товар в сцене: сид — у шага, фото товара — исходником, а не строкой с именем файла', () => {
    const i = stepInfo(run('product-scene', { items: [11, 12], params: { image: 'u-1.png', prompt: 'шёлк' } }), step({ item: 12 }), by('product-scene'), tasks)
    expect(i.model).toBe('Qwen Edit 2511')
    expect(row(i.params, 'Сид')).toBe('12')
    expect(i.inputs).toEqual([{ label: 'Фото товара', name: 'u-1.png', kind: 'image' }])
    expect(i.source).toBeNull() // «до / после» с фото товара не сложить: это другой кадр
    expect(i.texts).toEqual([{ label: 'Сцена', text: 'шёлк', mono: false }])
  })
  it('JSON на входе — такой же текст, только моноширинный; особого случая нет', () => {
    const i = stepInfo(run('film', { params: { film: '{"title":"Проба"}' }, items: [] }), step({ item: null }), by('film'), tasks)
    expect(i.texts).toEqual([{ label: 'Описание ролика (JSON)', text: '{"title":"Проба"}', mono: true }])
  })
  it('описания пайплайна нет — показываем, что известно, и не падаем', () => {
    const i = stepInfo(run('gone', { params: { model: '4xLSDIR.pth', x: 1 } }), step(), undefined, [])
    expect(i).toMatchObject({ task: 'gone', model: '×4, фото', style: null, params: [], texts: [], source: null })
  })
  it('корень результата — тот, что записан у шага', () => {
    expect(stepInfo(run('upscale'), step({ result: { ...step().result!, root: 'work' } }), by('upscale'), tasks).file).toMatchObject({ root: 'work' })
    expect(stepInfo(run('upscale'), step({ result: null }), by('upscale'), tasks).file).toBeNull()
  })
})

describe('какой это шаг', () => {
  const d: RunDetail = { run: run('upscale'), steps: [step(), step({ seq: 2, result: { ...step().result!, path: 'проба/b.png', url: '/f/b.png' } })], events: [] }
  const cand = (over: Partial<LbCandidate>): LbCandidate => ({ id: 'result', label: '', url: '/x', kind: 'image', ...over })
  it('по прогону и номеру шага', () => {
    expect(findStep(cand({ star: { runId: 'run_1', seq: 2, starred: false } }), [d])?.step.seq).toBe(2)
    expect(findStep(cand({ star: { runId: 'run_9', seq: 2, starred: false } }), [d])).toBeNull()
  })
  it('экраны сравнения номера не дают — узнаём по адресу и пути файла', () => {
    expect(findStep(cand({ url: '/f/b.png', path: 'проба/b.png' }), [d])?.step.seq).toBe(2)
    expect(findStep(cand({ url: '/f/b.png' }), [d])).toBeNull()
  })
})

describe('сведения о файле', () => {
  const m = { kind: 'image' as const, width: 2048, height: 1024, bytes: 1536 * 1024, seconds: null }
  it('было → стало, вес, время карты, когда', () => {
    const rows = factRows({ media: m, before: { width: 512, height: 256 }, gpuSeconds: 6, wallSeconds: null, doneAt: '2026-12-29T10:01:00' })
    expect(rows).toEqual([
      { label: 'Размер', value: '512 × 256 → 2048 × 1024' }, { label: 'Вес', value: '1,5 МБ' }, { label: 'Время карты', value: '6 с' }, { label: 'Сделано', value: '29.12 10:01' },
    ])
  })
  it('размер не изменился — один раз; чего не знаем, того не пишем', () => {
    expect(factRows({ media: m, before: { width: 2048, height: 1024 }, gpuSeconds: null, wallSeconds: null, doneAt: null }).map((r) => r.value)).toEqual(['2048 × 1024', '1,5 МБ'])
    expect(factRows({ media: null, before: null, gpuSeconds: null, wallSeconds: null, doneAt: null })).toEqual([])
  })
  it('ролик: длина; программе карта не нужна — время на часах', () => {
    const rows = factRows({ media: { ...m, kind: 'video', seconds: 83, fps: 30 }, before: null, gpuSeconds: 0, wallSeconds: 12, doneAt: null })
    expect(row(rows, 'Длина')).toBe('1 мин 23 с')
    expect(row(rows, 'Время работы')).toBe('12 с, без видеокарты')
    expect(row(rows, 'Время карты')).toBeUndefined()
  })
})

describe('дальше', () => {
  it('задачи, которые возьмут этот файл; у каждой ссылка с самим файлом', () => {
    const next = nextTasks(tasks, P, { root: 'outputs', path: 'проба/a.png', kind: 'image' })
    expect(next.map((n) => n.verb)).toEqual(['Увеличить', 'Перерисовать', 'Поставить в сцену'])
    expect(new URLSearchParams(next[0]!.to.slice(2)).get('pc')).toBe('outputs/проба/a.png')
  })
  it('файла нет — предлагать нечего', () => expect(nextTasks(tasks, P, null)).toEqual([]))
})
