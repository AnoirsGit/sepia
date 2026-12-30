// Qwen Image 2.1: правка со стилями, галочка «Быстро» и новая картинка — всё на нодах ядра ComfyUI.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildTasks, resolveChoice } from '../../shared/tasks.ts'
import { buildWorkflow } from '../src/execute.ts'
import { loadPipelines } from '../src/pipelines.ts'
import { repoPipelines } from './helpers.ts'

const catalog = await loadPipelines(repoPipelines)
const get = (id: string) => catalog.items.get(id)!
const input = (pipeline: string) => ({ pipeline, params: {}, items: ['a.png'], vary: null, save: null })
const node = (wf: ReturnType<typeof buildWorkflow>, title: string) => Object.values(wf).find((n) => n._meta?.title === title)!

// Ноды, которые есть в самом ComfyUI: сторонний набор нод этим пайплайнам не нужен — это и проверяем.
const CORE = ['UNETLoader', 'CLIPLoader', 'VAELoader', 'LoraLoaderModelOnly', 'LoadImage', 'ImageScaleToTotalPixels', 'StringConcatenate', 'StringFormat', 'TextGenerate',
  'ComfySwitchNode', 'TextEncodeQwenImage21', 'KSamplerSelect', 'BasicScheduler', 'ManualSigmas', 'SamplerCustom', 'ResolutionSelector', 'EmptyLatentImage', 'VAEDecode', 'SaveImage']

test('три пайплайна Qwen Image 2.1: только ноды ядра, лицензия сказана в описании', () => {
  for (const id of ['qwen21-edit', 'qwen21-edit-fast', 'qwen21-new']) {
    const { pipeline, workflow } = get(id)
    assert.deepEqual(Object.values(workflow).map((n) => n.class_type).filter((c) => !CORE.includes(c)), [], id)
    assert.match(pipeline.description, /только некоммерческое использование/, id)
    // Чужих LoRA форма не предлагает: семейство «qwen» — это и 2511, а её LoRA к 2.1 не подходят.
    assert.equal(pipeline.lora, undefined, id)
    // Каждый файл из графа назван в models — иначе человек не узнает, что скачать.
    const files = Object.values(workflow).flatMap((n) => Object.values(n.inputs)).filter((v): v is string => typeof v === 'string' && v.endsWith('.safetensors'))
    assert.deepEqual([...new Set(files)].sort(), pipeline.models.map((m) => m.split('/').pop()!).sort(), id)
  }
})

test('восемь стилей: набор меняет инструкцию и не трогает «что сохранить»', () => {
  for (const id of ['qwen21-edit', 'qwen21-edit-fast']) {
    const lp = get(id)
    assert.deepEqual(lp.pipeline.presets!.map((p) => p.id), ['anime', 'watercolor', 'oil', '3d', 'pixel', 'comic', 'sketch', 'cyberpunk'])
    const wf = buildWorkflow(lp, { ...input(id), params: { keep: 'Keep the letters AB.' } } as never, { preset: 'pixel', image: 'sepia/a.png' }, 'sepia/r/1')
    assert.match(String(node(wf, 'Instruction').inputs.string_a), /pixel art/)
    assert.equal(node(wf, 'Instruction').inputs.string_b, 'Keep the letters AB.')
    assert.equal(node(wf, 'Input image').inputs.image, 'sepia/a.png')
    assert.equal(node(wf, 'Save').inputs.filename_prefix, 'sepia/r/1')
  }
})

test('«Дописать инструкцию за меня» доходит до переключателя числом: строку "0" ComfyUI прочитал бы как «да»', () => {
  const lp = get('qwen21-edit')
  const at = (auto_prompt?: string) => node(buildWorkflow(lp, { ...input('qwen21-edit'), params: auto_prompt ? { auto_prompt } : {} } as never, {}, 'p'), 'Auto prompt').inputs.switch
  assert.deepEqual([at(), at('0'), at('1')], [0, 0, 1])
})

test('галочка «Быстро»: та же модель, другой пайплайн — LoRA Turbo и свои 6 шагов', () => {
  const { tasks } = buildTasks([...catalog.items.values()].map((x) => x.pipeline))
  assert.deepEqual(resolveChoice(tasks, { task: 'restyle', model: 'qwen-image-21' }), { target: { pipelineId: 'qwen21-edit', params: {} } })
  assert.deepEqual(resolveChoice(tasks, { task: 'restyle', model: 'qwen-image-21', toggles: ['fast'] }), { target: { pipelineId: 'qwen21-edit-fast', params: {} } })
  const wf = get('qwen21-edit-fast').workflow
  assert.equal(String(node(wf, 'Scheduler').inputs.sigmas).split(',').length - 1, 6)
  assert.equal(node(wf, 'Turbo LoRA').inputs.strength_model, 1)
})
