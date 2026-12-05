import { describe, expect, it } from 'vitest'
import type { ModelFile, Pipeline } from '@contract'
import { buildTasks } from '@tasks'
import upscale from '@pipelines/upscale/pipeline.json'
import seedImage from '@pipelines/seedvr2-image/pipeline.json'
import krea from '@pipelines/krea2-i2i/pipeline.json'
import kreaFace from '@pipelines/krea2-face/pipeline.json'
import qwen from '@pipelines/style-edit/pipeline.json'
import { clickModel, fitPick, pickOfAddress, pickOfRun, pickTask, primaryTarget, togglesOf } from './pick'

const P = [upscale, seedImage, krea, kreaFace, qwen] as unknown as Pipeline[]
const disk = { upscale: ['4x-UltraSharp.pth', 'RealESRGAN_x2plus.pth'].map((name): ModelFile => ({ name, kind: 'upscale', family: null, familySource: null, bytes: 1 })) }
const { tasks } = buildTasks(P, disk)
const restyle = tasks.find((t) => t.id === 'restyle')!
const up = tasks.find((t) => t.id === 'upscale')!

describe('выбор «задача × модель»', () => {
  it('задача открывается на последней модели и её галочках; модели нет — на первой', () => {
    expect(pickTask(restyle, null)).toEqual({ task: 'restyle', models: ['krea2-pn'], toggles: [] })
    expect(pickTask(restyle, { task: 'restyle', models: ['qwen-edit-2511'], toggles: ['faces'] })).toEqual({ task: 'restyle', models: ['qwen-edit-2511'], toggles: [] }) // у Qwen галочки нет
    expect(pickTask(restyle, { task: 'restyle', models: ['krea2-pn'], toggles: ['faces'] }).toggles).toEqual(['faces'])
    expect(pickTask(up, { task: 'upscale', models: ['удалён.pth'], toggles: [] }).models).toEqual(['4x-UltraSharp.pth'])
  })
  it('строка без сравнения — одна; со сравнением — добавить и убрать, последнюю не снять', () => {
    const p = { task: 'upscale', models: ['4x-UltraSharp.pth'], toggles: [] }
    expect(clickModel(p, 'seedvr2-3b', false).models).toEqual(['seedvr2-3b'])
    const two = clickModel(p, 'seedvr2-3b', true)
    expect(two.models).toEqual(['4x-UltraSharp.pth', 'seedvr2-3b'])
    expect(clickModel(two, '4x-UltraSharp.pth', true).models).toEqual(['seedvr2-3b'])
    expect(clickModel(p, '4x-UltraSharp.pth', true)).toBe(p)
  })
  it('галочка «Доводить лица» ведёт в krea2-face; при сравнении сказано, у кого она есть', () => {
    const p = { task: 'restyle', models: ['krea2-pn'], toggles: ['faces'] }
    expect(primaryTarget(restyle, p)?.pipelineId).toBe('krea2-face')
    expect(primaryTarget(restyle, { ...p, toggles: [] })?.pipelineId).toBe('krea2-i2i')
    expect(togglesOf(restyle, p).map((g) => [g.label, g.only])).toEqual([['Доводить лица', null]])
    expect(togglesOf(restyle, { ...p, models: ['qwen-edit-2511', 'krea2-pn'] })[0]!.only).toEqual(['Krea 2 · PN'])
    expect(togglesOf(restyle, { ...p, models: ['qwen-edit-2511'] })).toEqual([])
  })
  it('выбор сверяется с тем, что подходит файлам', () => {
    const onlyUp = tasks.filter((t) => t.id === 'upscale')
    expect(fitPick(onlyUp, { task: 'restyle', models: ['krea2-pn'], toggles: [] })).toBeNull()
    expect(fitPick(onlyUp, { task: 'upscale', models: ['нет', 'seedvr2-3b'], toggles: [] })?.models).toEqual(['seedvr2-3b'])
  })
})

describe('выбор из прогона и из адреса', () => {
  it('«Повторить»: сравнение моделей прогона — снова «сравнить модели»', () => {
    expect(pickOfRun(tasks, { pipelineId: 'upscale', params: {}, vary: { param: 'model', values: ['RealESRGAN_x2plus.pth', '4x-UltraSharp.pth'] } }))
      .toEqual({ pick: { task: 'upscale', models: ['RealESRGAN_x2plus.pth', '4x-UltraSharp.pth'], toggles: [] }, compare: true })
    expect(pickOfRun(tasks, { pipelineId: 'krea2-face', params: { model: 'krea2/krea2_pn_fp8.safetensors' }, vary: null }))
      .toEqual({ pick: { task: 'restyle', models: ['krea2-pn'], toggles: ['faces'] }, compare: false })
    // Файла сравнения нет в каталоге — сравнение остаётся внутри прогона, выбор — первая строка.
    expect(pickOfRun(tasks, { pipelineId: 'upscale', params: {}, vary: { param: 'model', values: ['удалён.pth', '4x-UltraSharp.pth'] } })?.compare).toBe(false)
  })
  it('адрес ?pipeline=&model=: строка, а без неё — первая строка пайплайна', () => {
    expect(pickOfAddress(tasks, 'krea2-face', null)).toEqual({ task: 'restyle', models: ['krea2-pn'], toggles: ['faces'] })
    expect(pickOfAddress(tasks, 'upscale', 'RealESRGAN_x2plus.pth')?.models).toEqual(['RealESRGAN_x2plus.pth'])
    expect(pickOfAddress(tasks, 'upscale', 'seedvr2-3b')?.models).toEqual(['4x-UltraSharp.pth']) // эта строка ведёт в другой пайплайн
    expect(pickOfAddress(tasks, 'нет', null)).toBeNull()
  })
})
