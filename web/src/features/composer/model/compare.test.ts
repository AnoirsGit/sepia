import { describe, expect, it } from 'vitest'
import type { ModelFile, Pipeline, Upload } from '@contract'
import { buildTasks } from '@tasks'
import upscale from '@pipelines/upscale/pipeline.json'
import seedImage from '@pipelines/seedvr2-image/pipeline.json'
import krea from '@pipelines/krea2-i2i/pipeline.json'
import kreaFace from '@pipelines/krea2-face/pipeline.json'
import qwen from '@pipelines/style-edit/pipeline.json'
import { selectPreset } from '@/features/new-run/model/request'
import { requestsFor, withTarget } from './compare'
import { emptyDraft, withUploads } from './composer'
import { primaryTarget } from '@/features/task-pick/model/pick'

const P = [upscale, seedImage, krea, kreaFace, qwen] as unknown as Pipeline[]
const disk = { upscale: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'].map((name): ModelFile => ({ name, kind: 'upscale', family: null, familySource: null, bytes: 1 })) }
const { tasks } = buildTasks(P, disk)
const by = (id: string) => P.find((p) => p.id === id)!
const up = (name: string): Upload => ({ name, original: name, bytes: 1, url: '', kind: 'image', width: null, height: null, seconds: null })
const files = [up('a.png'), up('b.png')]
const fam = () => undefined

/** Черновик главной модели — как его собирает полоса: файлы, потом значение модели из строки. */
function main(pick: { task: string; models: string[]; toggles: string[] }, change = (d: ReturnType<typeof emptyDraft>) => d) {
  const target = primaryTarget(tasks.find((t) => t.id === pick.task)!, pick)!
  const pipeline = by(target.pipelineId)
  return { pipeline, draft: withTarget(change(withUploads(pipeline, emptyDraft(pipeline), files)), target) }
}

describe('выбор → запросы', () => {
  it('одна модель — один прогон с её значением модели, даже если в черновике было запомнено чужое', () => {
    const pick = { task: 'restyle', models: ['qwen-edit-2511'], toggles: [] }
    // В запомненном черновике Qwen лежит файл Krea 2 (ошибка 03.12) — значение из строки его перекрывает.
    const m = main(pick, (d) => selectPreset(by('style-edit'), { ...d, values: { ...d.values, model: 'krea2/krea2_pn_fp8.safetensors' } }, 'anime'))
    const { runs, skipped } = requestsFor(tasks, P, pick, m, files, fam)
    expect(skipped).toEqual([])
    expect(runs.map((r) => [r.pipeline.id, r.req.params.model, r.req.items])).toEqual([['style-edit', 'qwen-image-edit-2511-Q5_K_M.gguf', ['a.png', 'b.png']]])
  })
  it('«сравнить модели» в апскейле: два файла с диска — одним прогоном со сравнением, SeedVR2 — своим', () => {
    const pick = { task: 'upscale', models: ['4x-UltraSharp.pth', 'seedvr2-3b', 'RealESRGAN_x2plus.pth'], toggles: [] }
    const { runs } = requestsFor(tasks, P, pick, main(pick), files, fam)
    expect(runs.map((r) => r.pipeline.id)).toEqual(['upscale', 'seedvr2-image'])
    expect(runs[0]!.req.vary).toEqual({ param: 'model', values: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'] })
    expect(runs[0]!.req.params.model).toBeUndefined()
    expect(runs[1]!.req.params.model).toBe('seedvr2_ema_3b_fp8_e4m3fn.safetensors')
    expect(runs.every((r) => r.req.items?.length === 2)).toBe(true)
  })
  it('Krea 2 с лицами против Qwen: стиль переезжает со значениями Qwen, галочка — только у Krea', () => {
    const pick = { task: 'restyle', models: ['krea2-pn', 'qwen-edit-2511'], toggles: ['faces'] }
    const m = main(pick, (d) => selectPreset(by('krea2-face'), d, 'watercolor'))
    const { runs } = requestsFor(tasks, P, pick, m, files, fam)
    expect(runs.map((r) => [r.pipeline.id, r.req.params.preset, r.req.params.model])).toEqual([
      ['krea2-face', 'watercolor', 'krea2/krea2_pn_fp8.safetensors'],
      ['style-edit', 'watercolor', 'qwen-image-edit-2511-Q5_K_M.gguf'],
    ])
    // Стилевая LoRA Krea в запрос Qwen не попала: её поле задаёт стиль Qwen, а не перенос.
    expect(runs[1]!.req.params.style_lora).toBeUndefined()
  })
  it('модели без нужного стиля пропускаются с причиной, остальные идут', () => {
    const pick = { task: 'restyle', models: ['krea2-pn', 'qwen-edit-2511'], toggles: [] }
    const m = main(pick, (d) => selectPreset(by('krea2-i2i'), d, 'tarot')) // «Таро» у Qwen нет
    const { runs, skipped } = requestsFor(tasks, P, pick, m, files, fam)
    expect(runs.map((r) => r.pipeline.id)).toEqual(['krea2-i2i'])
    expect(skipped).toEqual([{ models: ['qwen-edit-2511'], why: 'не выбран стиль' }])
  })
})
