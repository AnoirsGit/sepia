import { describe, expect, it } from 'vitest'
import { familyFromName, familyOfName } from './family'

describe('семейство по имени файла', () => {
  it.each([
    ['qwen-image-edit-2511-Q5_K_M.gguf', 'qwen'],
    ['Qwen_Image_VAE.safetensors', 'qwen'],
    ['krea2_turbo_int8_convrot.safetensors', 'krea2'],
    ['krea-2-pn.safetensors', 'krea2'],
    ['krea_dev.safetensors', 'krea2'],
    ['wan2.2_i2v.safetensors', 'wan'],
    ['wan22_high.gguf', 'wan'],
    ['my_wan.safetensors', 'wan'],
    ['wan_2.1_vae.safetensors', 'wan'],
    ['flux1-dev.safetensors', 'flux'],
    ['ltx-video-2b.safetensors', 'ltx'],
    ['swan.safetensors', null],
    ['wander.safetensors', null],
    ['sdxl_base.safetensors', null],
  ])('%s → %s', (name, fam) => expect(familyFromName(name)).toBe(fam))
  it('смотрит только последнюю часть пути', () => expect(familyFromName('misc/qwen/x.gguf')).toBeNull())
  it('значение параметра: папка главнее имени', () => {
    expect(familyOfName('krea2/qwen-like.safetensors')).toBe('krea2')
    expect(familyOfName('qwen-edit.gguf')).toBe('qwen')
  })
})
