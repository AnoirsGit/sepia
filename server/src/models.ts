// Файлы моделей у ComfyUI: диффузионные, текстовые кодировщики, VAE. Только чтение: sepia ничего в models/ не пишет.
import { readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ModelFile, ModelKind, PipelineParam } from '../../shared/types.ts'
import type { FamilyStore } from './families.ts'

export const MODEL_KINDS: readonly ModelKind[] = ['diffusion', 'text_encoder', 'vae']

/** Папки вида внутри `models/`; значение для ноды — путь от этой папки (так его ждёт UNETLoader). Первая папка главнее при совпадении имён. */
const DIRS: Record<ModelKind, string[]> = {
  diffusion: ['diffusion_models', 'unet'],
  text_encoder: ['text_encoders', 'clip'],
  vae: ['vae'],
}
const EXTS = ['.safetensors', '.gguf']
const MAX_DEPTH = 4

function walk(dir: string, rel: string, depth: number, out: Array<{ name: string; bytes: number }>) {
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
      if (depth < MAX_DEPTH) walk(abs, name, depth + 1, out)
    } else if (isFile && EXTS.some((x) => e.name.toLowerCase().endsWith(x))) {
      try {
        out.push({ name, bytes: statSync(abs).size })
      } catch { /* исчез между чтениями */ }
    }
  }
}

/**
 * Файлы моделей вида `kind`. Семейство: ручной выбор > первая папка пути > неизвестно (null).
 * Заголовки не читаем: файлы большие, а семейство моделей по ним не надёжнее папки.
 */
export function listModels(root: string, kind?: ModelKind, fam?: FamilyStore, family?: string): ModelFile[] {
  const out: ModelFile[] = []
  for (const k of kind ? [kind] : MODEL_KINDS) {
    const seen = new Set<string>()
    for (const d of DIRS[k]) {
      const found: Array<{ name: string; bytes: number }> = []
      walk(join(root, d), '', 1, found)
      for (const f of found) {
        if (seen.has(f.name)) continue
        seen.add(f.name)
        const manual = fam?.get('model', `${k}:${f.name}`)
        const folder = f.name.includes('/') ? f.name.split('/')[0]! : null
        const fm: ModelFile = manual
          ? { name: f.name, kind: k, family: manual, familySource: 'manual', bytes: f.bytes }
          : { name: f.name, kind: k, family: folder, familySource: folder ? 'folder' : null, bytes: f.bytes }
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
