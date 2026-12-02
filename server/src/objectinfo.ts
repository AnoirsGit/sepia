// Типы и варианты входов нод — у самого ComfyUI (`GET /object_info/<класс>`). Ответы кэшируются в data/ по версии
// ComfyUI: упала связь — берём последний кэш; кэша нет — вызывающий угадывает тип по значению в графе.
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

export interface InputSpec {
  type: 'select' | 'int' | 'float' | 'text' | 'bool'
  options?: string[]
  min?: number
  max?: number
  step?: number
}
type Defs = Record<string, any>

/** Описание одного входа из ответа ComfyUI: `['INT', {min, max}]`, `[['a','b']]`, `['COMBO', {options}]`; не поддерживаемое (связь) — undefined. */
export function specOf(def: any, input: string): InputSpec | undefined {
  const raw = def?.input?.required?.[input] ?? def?.input?.optional?.[input]
  if (!Array.isArray(raw)) return undefined
  const [t, opts] = raw
  const o = opts && typeof opts === 'object' ? opts : {}
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)
  if (Array.isArray(t)) return { type: 'select', options: t.map(String) }
  if (t === 'COMBO' && Array.isArray(o.options)) return { type: 'select', options: o.options.map(String) }
  if (t === 'INT') return { type: 'int', min: num(o.min), max: num(o.max), step: num(o.step) }
  if (t === 'FLOAT') return { type: 'float', min: num(o.min), max: num(o.max), step: num(o.step) }
  if (t === 'BOOLEAN') return { type: 'bool' }
  if (t === 'STRING') return { type: 'text' }
  return undefined
}

export interface ObjectInfo {
  /** Описание входа по кэшу в памяти (синхронно, для проверки запроса); undefined — про класс ничего не известно. */
  lookup(classType: string, input: string): InputSpec | undefined
  /** Дополнить кэш у ComfyUI для этих классов; false — ComfyUI не ответил (остался прежний кэш). */
  refresh(base: string, classes: string[]): Promise<boolean>
}

export function openObjectInfo(dir: string, fetchFn: typeof fetch = fetch): ObjectInfo {
  let version = ''
  let defs: Defs = {}
  // Старт: последний по времени кэш — чтобы без ComfyUI проверка запроса знала типы.
  try {
    const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => ({ f, t: statSync(join(dir, f)).mtimeMs })).sort((a, b) => b.t - a.t)
    if (files[0]) {
      defs = JSON.parse(readFileSync(join(dir, files[0].f), 'utf8'))
      version = files[0].f.slice(0, -5)
    }
  } catch { /* кэша нет */ }

  const get = async (base: string, path: string) => {
    const res = await fetchFn(base + path, { signal: AbortSignal.timeout(3000) })
    if (!res.ok) throw new Error(`${path}: ${res.status}`)
    return res.json() as Promise<any>
  }

  return {
    lookup: (cls, input) => (Object.hasOwn(defs, cls) ? specOf(defs[cls], input) : undefined),
    async refresh(base, classes) {
      let v: string
      try {
        const stats = await get(base, '/system_stats')
        v = String(stats?.system?.comfyui_version ?? 'unknown').replace(/[^\w.-]/g, '_')
      } catch {
        return false
      }
      if (v !== version) { defs = {}; version = v } // обновили ComfyUI — прежние описания нод не годятся
      let changed = false
      for (const cls of new Set(classes)) {
        if (Object.hasOwn(defs, cls)) continue
        try {
          const one = await get(base, `/object_info/${encodeURIComponent(cls)}`)
          if (one?.[cls]) { defs[cls] = one[cls]; changed = true }
        } catch { /* нет такой ноды или ответ оборвался: этот класс останется угаданным */ }
      }
      if (changed) {
        mkdirSync(dir, { recursive: true })
        const tmp = join(dir, `${version}.${randomUUID()}.tmp`)
        writeFileSync(tmp, JSON.stringify(defs))
        renameSync(tmp, join(dir, `${version}.json`))
      }
      return true
    },
  }
}
