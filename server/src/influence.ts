// Что в графе «влияет на результат»: списки по имени входа и классу ноды, в одном месте.
// Всё, чего здесь нет, скрыто (filename_prefix, device, upscale_method, tiling…) и показывается только по «показать всё остальное».
import type { ModelKind, NodeGroupId } from '../../shared/types.ts'

export const GROUP_LABELS: Record<NodeGroupId, string> = {
  models: 'Модели', lora: 'LoRA в графе', sampler: 'Сэмплер', size: 'Размер', prompts: 'Промпты', video: 'Видео', other: 'Остальное',
}
export const GROUP_ORDER: NodeGroupId[] = ['models', 'lora', 'sampler', 'size', 'prompts', 'video', 'other']

/** Входы-файлы моделей; значение — вид (из него берётся список с диска) или null, если вида у нас нет (чекпойнты, апскейлеры). */
const MODEL_INPUTS: Record<string, ModelKind | null> = {
  unet_name: 'diffusion', ckpt_name: null, model_name: null,
  clip_name: 'text_encoder', clip_name1: 'text_encoder', clip_name2: 'text_encoder', clip_name3: 'text_encoder',
  vae_name: 'vae',
}
const LORA_INPUTS = new Set(['lora_name', 'strength_model', 'strength_clip', 'strength'])
const SAMPLER_INPUTS = new Set(['seed', 'noise_seed', 'steps', 'cfg', 'sampler_name', 'scheduler', 'denoise', 'shift', 'guidance'])
const SIZE_INPUTS = new Set(['width', 'height', 'megapixels', 'batch_size', 'scale_by', 'resolution_steps'])
const VIDEO_INPUTS = new Set(['frame_rate', 'fps', 'length', 'crf'])

export interface Influence { group: NodeGroupId; kind?: ModelKind }

/** Группа входа или null, если вход на результат не влияет (или мы не знаем, что он влияет). */
export function classify(classType: string, input: string): Influence | null {
  if (LORA_INPUTS.has(input) && (/lora/i.test(classType) || input === 'lora_name')) return { group: 'lora' }
  if (Object.hasOwn(MODEL_INPUTS, input)) {
    const kind = MODEL_INPUTS[input]
    return kind ? { group: 'models', kind } : { group: 'models' }
  }
  if (SAMPLER_INPUTS.has(input)) return { group: 'sampler' }
  if (SIZE_INPUTS.has(input)) return { group: 'size' }
  if ((input === 'text' || input === 'prompt') && /encode|prompt/i.test(classType)) return { group: 'prompts' }
  if (VIDEO_INPUTS.has(input)) return { group: 'video' }
  return null
}
