// Поддельный судья-правило для проверки самого замерщика: «картинка живая, если у серого 64×64 есть разброс яркости».
// Ловит чёрное и плоское и почти ничего больше — на этом и видно, зачем нужна полнота по видам брака.
import { execFileSync } from 'node:child_process'
import type { ManifestItem, Verdict } from './judge-metrics.ts'

export function grayVariance(file: string): number {
  const raw = execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-i', file, '-frames:v', '1', '-vf', 'scale=64:64,format=gray', '-f', 'rawvideo', '-'], { stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 20 })
  let s = 0
  for (const b of raw) s += b
  const m = s / raw.length
  let v = 0
  for (const b of raw) v += (b - m) ** 2
  return v / raw.length
}

export function ruleJudge(items: ManifestItem[], dir: string, minVariance = 100): Verdict[] {
  return items.map((it) => ({ id: it.id, pass: grayVariance(`${dir}/${it.file}`) >= minVariance }))
}
