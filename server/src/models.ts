// Файлы моделей у ComfyUI: диффузионные, текстовые кодировщики, VAE. Только чтение: sepia ничего в models/ не пишет.
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelFile, ModelKind, PipelineParam } from '../../shared/types.ts'
import { familyFromName, type FamilyStore } from './families.ts'
import type { ObjectInfo } from './objectinfo.ts'

export const MODEL_KINDS: readonly ModelKind[] = ['diffusion', 'text_encoder', 'vae', 'upscale', 'seedvr2']

/** Папки вида внутри `models/`; значение для ноды — путь от этой папки (так его ждёт UNETLoader). Первая папка главнее при совпадении имён. */
const DIRS: Record<ModelKind, string[]> = {
  diffusion: ['diffusion_models', 'unet'],
  text_encoder: ['text_encoders', 'clip'],
  vae: ['vae'],
  upscale: ['upscale_models'],
  seedvr2: ['SEEDVR2'],
}
const EXTS = ['.safetensors', '.gguf']
/** Расширения вида, когда они не как у остальных: апскейлеры бывают и pickle (.pth/.pt) — открывает их spandrel в ComfyUI, мы только называем файл. */
const KIND_EXTS: Partial<Record<ModelKind, string[]>> = { upscale: ['.pth', '.safetensors', '.pt'] }
/** Виды без семейств: апскейлеру и SeedVR2 семейство не нужно, ни папка, ни имя его не задают. */
export const NO_FAMILY_KINDS: readonly ModelKind[] = ['upscale', 'seedvr2']
/** Файл в папке вида, который к виду не относится: VAE лежит рядом с моделями SeedVR2, но выбирается не здесь. */
const SKIP: Partial<Record<ModelKind, RegExp>> = { seedvr2: /vae/i }
const MAX_DEPTH = 4

function walk(dir: string, rel: string, depth: number, out: Array<{ name: string; bytes: number }>, exts: string[] = EXTS, skip?: RegExp) {
  let entries
  try {
    entries = readdirSync(dir, { withFileTypes: true })
  } catch {
    return // папки нет — моделей этого вида там нет
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue
    const abs = join(dir, e.name)
    const name = rel ? `${rel}/${e.name}` : e.name
    let isDir = e.isDirectory()
    let isFile = e.isFile()
    if (e.isSymbolicLink()) {
      try {
        const s = statSync(abs)
        isDir = s.isDirectory()
        isFile = s.isFile()
      } catch { continue }
    }
    if (isDir) {
      if (depth < MAX_DEPTH) walk(abs, name, depth + 1, out, exts, skip)
    } else if (isFile && exts.some((x) => e.name.toLowerCase().endsWith(x)) && !skip?.test(e.name)) {
      try {
        out.push({ name, bytes: statSync(abs).size })
      } catch { /* исчез между чтениями */ }
    }
  }
}

/**
 * Файлы моделей вида `kind`. Семейство: ручной выбор > первая папка пути > догадка по имени файла > неизвестно (null).
 * Заголовки не читаем: файлы большие, а семейство моделей по ним не надёжнее папки.
 */
export function listModels(root: string, kind?: ModelKind, fam?: FamilyStore, family?: string): ModelFile[] {
  const out: ModelFile[] = []
  for (const k of kind ? [kind] : MODEL_KINDS) {
    const seen = new Set<string>()
    for (const d of DIRS[k]) {
      const found: Array<{ name: string; bytes: number }> = []
      walk(join(root, d), '', 1, found, KIND_EXTS[k], SKIP[k])
      for (const f of found) {
        if (seen.has(f.name)) continue
        seen.add(f.name)
        if (NO_FAMILY_KINDS.includes(k)) {
          if (family === undefined) out.push({ name: f.name, kind: k, family: null, familySource: null, bytes: f.bytes })
          continue
        }
        const manual = fam?.get('model', `${k}:${f.name}`)
        const folder = f.name.includes('/') ? f.name.split('/')[0]! : null
        const byName = folder ? null : familyFromName(f.name)
        const fm: ModelFile = manual
          ? { name: f.name, kind: k, family: manual, familySource: 'manual', bytes: f.bytes }
          : folder
            ? { name: f.name, kind: k, family: folder, familySource: 'folder', bytes: f.bytes }
            : { name: f.name, kind: k, family: byName, familySource: byName ? 'name' : null, bytes: f.bytes }
        if (family === undefined || fm.family === family) out.push(fm)
      }
    }
  }
  return out.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name))
}

/**
 * Проверка значения параметра `model` для запроса: файл есть в списке своего вида, и его семейство подходит
 * параметру (`spec.family`); неизвестное семейство (файл в корне папки) подходит — интерфейс только предупреждает.
 */
export function checkModelValue(root: string, fam: FamilyStore | undefined, spec: PipelineParam, value: string, label: string): string | null {
  if (!spec.kind) return null
  const file = listModels(root, spec.kind, fam).find((f) => f.name === value)
  if (!file) return `${label}: файла «${value}» нет среди моделей вида «${spec.kind}»`
  if (spec.family && file.family && file.family !== spec.family) return `${label}: «${value}» — семейство «${file.family}», а нужно «${spec.family}»`
  return null
}

/** Расширения, которые загрузчик ноды принимает, когда ComfyUI не отдал список файлов (нет связи и кэша). null — правила нет. */
function loaderExts(classType: string): string[] | null {
  if (/gguf/i.test(classType)) return ['.gguf']
  if (classType === 'UNETLoader') return ['.safetensors', '.sft', '.pt']
  return null
}

/**
 * Сможет ли ноде-загрузчику загрузить этот файл. Есть список вариантов входа в кэше object_info — значение должно
 * в нём быть (так ComfyUI и ответит на запуск); нет — запасное правило по расширению: UnetLoaderGGUF и прочие
 * «GGUF» берут только .gguf, UNETLoader — .safetensors/.sft/.pt. Иначе прогон упал бы в ComfyUI уже на карте.
 */
export function checkLoaderFits(info: ObjectInfo | undefined, classType: string | undefined, input: string, value: string, label: string): string | null {
  if (!classType) return null
  const spec = info?.lookup(classType, input)
  if (spec?.type === 'select' && spec.options?.length) {
    return spec.options.includes(value) ? null : `${label}: загрузчик «${classType}» не видит файл «${value}» (его нет в списке ComfyUI для этого входа)`
  }
  const exts = loaderExts(classType)
  if (exts && !exts.some((x) => value.toLowerCase().endsWith(x))) {
    return `${label}: загрузчик «${classType}» берёт только файлы ${exts.join(', ')}, а «${value}» — не такой`
  }
  return null
}
