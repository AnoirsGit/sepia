import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Правило Feature-Sliced Design: слой импортирует только слои ниже себя.
const ORDER = ['app', 'pages', 'widgets', 'features', 'entities', 'shared']
const root = join(__dirname, '..')

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n)
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []
  })
}

describe('слои FSD', () => {
  it('никто не импортирует слой выше себя', () => {
    const bad: string[] = []
    for (const layer of ORDER) {
      for (const f of files(join(root, layer))) {
        for (const m of readFileSync(f, 'utf8').matchAll(/from '@\/(\w+)\//g)) {
          if (ORDER.indexOf(m[1]!) < ORDER.indexOf(layer)) bad.push(`${f} → ${m[1]}`)
        }
      }
    }
    expect(bad).toEqual([])
  })
})
