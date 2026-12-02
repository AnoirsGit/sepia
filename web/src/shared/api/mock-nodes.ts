// Подделка `GET /pipelines/:id/nodes`: у демо-пайплайнов графов в браузере нет, поэтому входы описаны вручную —
// так, как их отдал бы сервер (группы по смыслу, типы от ComfyUI, входы, занятые параметрами, помечены).
import type { NodeGroup, NodeInput, PipelineNodes } from '@contract'

const SAMPLERS = ['euler', 'euler_ancestral', 'dpmpp_2m', 'dpmpp_sde', 'uni_pc']
const SCHEDULERS = ['simple', 'normal', 'karras', 'beta']

const inp = (nodeId: string, title: string, classType: string, input: string, value: NodeInput['value'], type: NodeInput['type'], more: Partial<NodeInput> = {}): NodeInput =>
  ({ nodeId, title, classType, input, value, type, typed: true, ...more })

const lora = (id: string, title: string, name: string, strength: number, by?: [string, string]): NodeInput[] => [
  inp(id, title, 'LoraLoaderModelOnly', 'lora_name', name, 'select', by ? { curatedBy: by[0] } : {}),
  inp(id, title, 'LoraLoaderModelOnly', 'strength_model', strength, 'float', { min: -2, max: 2, step: 0.05, ...(by ? { curatedBy: by[1] } : {}) }),
]

function styleEdit(): NodeGroup[] {
  return [
    { id: 'models', label: 'Модели', inputs: [
      inp('1', 'Unet Qwen-Image-Edit-2511 (GGUF)', 'UnetLoaderGGUF', 'unet_name', 'qwen-image-edit-2511-Q5_K_M.gguf', 'select', { kind: 'diffusion', curatedBy: 'model' }),
      inp('5', 'Text encoder Qwen2.5-VL', 'CLIPLoader', 'clip_name', 'qwen_2.5_vl_7b_fp8_scaled.safetensors', 'select', { kind: 'text_encoder', curatedBy: 'text_encoder' }),
      inp('6', 'VAE', 'VAELoader', 'vae_name', 'qwen_image_vae.safetensors', 'select', { kind: 'vae', curatedBy: 'vae' }),
    ] },
    { id: 'lora', label: 'LoRA в графе', inputs: [
      ...lora('2', 'Lightning 4 steps', 'qwen/Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors', 1),
      ...lora('7', 'Skin LoRA', 'qwen/qwen-edit-skin.safetensors', 0),
      ...lora('8', 'Style LoRA', 'qwen/anything2real_2601_A_final_patched.safetensors', 0, ['style_lora', 'style_lora_strength']),
    ] },
    { id: 'sampler', label: 'Сэмплер', inputs: [
      inp('3', 'ModelSamplingAuraFlow', 'ModelSamplingAuraFlow', 'shift', 3, 'float', { min: 0, max: 100, step: 0.01 }),
      inp('21', 'KSampler', 'KSampler', 'seed', 42, 'int', { min: 0, max: 2 ** 53, curatedBy: 'seed' }),
      inp('21', 'KSampler', 'KSampler', 'steps', 4, 'int', { min: 1, max: 10000 }),
      inp('21', 'KSampler', 'KSampler', 'cfg', 1, 'float', { min: 0, max: 100, step: 0.1 }),
      inp('21', 'KSampler', 'KSampler', 'sampler_name', 'euler', 'select', { options: SAMPLERS }),
      inp('21', 'KSampler', 'KSampler', 'scheduler', 'simple', 'select', { options: SCHEDULERS }),
      inp('21', 'KSampler', 'KSampler', 'denoise', 1, 'float', { min: 0, max: 1, step: 0.01 }),
    ] },
    { id: 'size', label: 'Размер', inputs: [
      inp('20', 'EmptyLatentImage', 'EmptyLatentImage', 'batch_size', 1, 'int', { min: 1, max: 4096 }),
      inp('41', 'Scale to total pixels', 'ImageScaleToTotalPixels', 'megapixels', 1, 'float', { min: 0.01, max: 16, step: 0.01, curatedBy: 'megapixels' }),
      inp('41', 'Scale to total pixels', 'ImageScaleToTotalPixels', 'resolution_steps', 1, 'int', { min: 1, max: 256 }),
    ] },
    { id: 'prompts', label: 'Промпты', inputs: [
      inp('10', 'Positive', 'TextEncodeQwenImageEdit', 'prompt', 'Make it a watercolor painting.', 'text', { curatedBy: 'prompt' }),
      inp('11', 'Negative', 'TextEncodeQwenImageEdit', 'prompt', '', 'text', { curatedBy: 'negative' }),
    ] },
  ]
}

function krea2(): NodeGroup[] {
  return [
    { id: 'models', label: 'Модели', inputs: [
      inp('98', 'Model Krea 2', 'UNETLoader', 'unet_name', 'krea2_turbo_int8_convrot.safetensors', 'select', { kind: 'diffusion', curatedBy: 'model' }),
      inp('99', 'Text encoder Qwen3-VL 4B', 'CLIPLoader', 'clip_name', 'qwen3vl_4b_fp8_scaled.safetensors', 'select', { kind: 'text_encoder', curatedBy: 'text_encoder' }),
      inp('100', 'VAE', 'VAELoader', 'vae_name', 'qwen_image_vae.safetensors', 'select', { kind: 'vae', curatedBy: 'vae' }),
    ] },
    { id: 'lora', label: 'LoRA в графе', inputs: lora('84', 'Style LoRA', 'krea2/krea2_softwatercolor.safetensors', 0, ['style_lora', 'style_lora_strength']) },
    { id: 'sampler', label: 'Сэмплер', inputs: [
      inp('150', 'KSampler', 'KSampler', 'seed', 42, 'int', { min: 0, max: 2 ** 53, curatedBy: 'seed' }),
      inp('150', 'KSampler', 'KSampler', 'steps', 8, 'int', { min: 1, max: 10000, curatedBy: 'steps' }),
      inp('150', 'KSampler', 'KSampler', 'cfg', 1.5, 'float', { min: 0, max: 100, step: 0.1 }),
      inp('150', 'KSampler', 'KSampler', 'sampler_name', 'euler', 'select', { options: SAMPLERS }),
      inp('150', 'KSampler', 'KSampler', 'scheduler', 'simple', 'select', { options: SCHEDULERS }),
    ] },
    { id: 'prompts', label: 'Промпты', inputs: [inp('90', 'Positive', 'CLIPTextEncode', 'text', 'Professional photograph, natural light.', 'text', { curatedBy: 'prompt' })] },
  ]
}

const REST: NodeGroup = { id: 'other', label: 'Остальное', inputs: [
  inp('5', 'Text encoder', 'CLIPLoader', 'device', 'default', 'select', { options: ['default', 'cpu'] }),
  inp('41', 'Scale to total pixels', 'ImageScaleToTotalPixels', 'upscale_method', 'lanczos', 'select', { options: ['nearest-exact', 'bilinear', 'area', 'bicubic', 'lanczos'] }),
] }

export function mockNodes(pipelineId: string, all: boolean): PipelineNodes {
  const groups = pipelineId === 'style-edit' ? styleEdit() : pipelineId === 'krea2-i2i' ? krea2() : []
  return { groups: all && groups.length ? [...groups, REST] : groups, typed: true }
}
