import { describe, expect, it } from 'vitest'
import type { Pipeline } from '@contract'
import { buildTasks } from '@tasks'
import upscale from '@pipelines/upscale/pipeline.json'
import upscaleVideo from '@pipelines/upscale-video/pipeline.json'
import seedImage from '@pipelines/seedvr2-image/pipeline.json'
import seedVideo from '@pipelines/seedvr2-video/pipeline.json'
import krea from '@pipelines/krea2-i2i/pipeline.json'
import kreaFace from '@pipelines/krea2-face/pipeline.json'
import kreaOnly from '@pipelines/krea2-face-only/pipeline.json'
import qwen from '@pipelines/style-edit/pipeline.json'
import scene from '@pipelines/product-scene/pipeline.json'
import banner from '@pipelines/brand-banner/pipeline.json'
import { offerFor } from './offer'

const P = [upscale, upscaleVideo, seedImage, seedVideo, krea, kreaFace, kreaOnly, qwen, scene, banner] as unknown as Pipeline[]
const { tasks } = buildTasks(P)

describe('что можно сделать с этими файлами', () => {
  it('картинки — задачи с картинками; видео — только видеозадачи', () => {
    expect(offerFor(tasks, P, 'image', 1).map((t) => t.label)).toEqual(['Апскейл фото', 'Стиль', 'Лица', 'Товар в сцене', 'Баннер'])
    expect(offerFor(tasks, P, 'video', 2).map((t) => t.label)).toEqual(['Апскейл видео'])
  })
  it('сколько файлов, столько и предлагаем: «Товар в сцене» берёт один, «Баннер» — до трёх', () => {
    expect(offerFor(tasks, P, 'image', 3).map((t) => t.id)).toEqual(['upscale', 'restyle', 'faces', 'banner'])
    expect(offerFor(tasks, P, 'image', 4).map((t) => t.id)).toEqual(['upscale', 'restyle', 'faces'])
  })
  it('галочка остаётся, только если её пайплайн тоже принимает файлы', () => {
    const noFace = P.map((p) => (p.id === 'krea2-face' ? { ...p, each: undefined } : p)) as Pipeline[]
    const krea2 = (list: Pipeline[]) => offerFor(tasks, list, 'image', 2).find((t) => t.id === 'restyle')!.models.find((m) => m.id === 'krea2-pn')!
    expect(krea2(P).toggles.map((g) => g.id)).toEqual(['faces'])
    expect(krea2(noFace).toggles).toEqual([])
  })
})
