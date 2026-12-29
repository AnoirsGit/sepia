// Подделка движка `unity/` (шаг 10б): договор тот же (unity/CONTRACT.md), редактора и карты нет. Зовут её как настоящий:
//   node cli.ts render --job job.json --out папка
// Без сцены — код 1 и причина в stderr; иначе заглушка `video.mp4`. Что получила — в `seen.json` рядом с job.json.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const args = process.argv.slice(2)
const arg = (name: string): string | undefined => { const i = args.indexOf(name); return i < 0 ? undefined : args[i + 1] }
if (args[0] !== 'render' || !arg('--job') || !arg('--out')) { console.error('подделка: неверный вызов'); process.exit(2) }

const job = JSON.parse(readFileSync(arg('--job')!, 'utf8')) as { params: { scene: string; format: string; quality: string } }
const scene = JSON.parse(job.params.scene) as { shot?: string }
writeFileSync('seen.json', JSON.stringify({ args, scene, format: job.params.format, quality: job.params.quality, lock: process.env.SEPIA_GPU_LOCK ?? null }))
if (scene.shot !== 'Cube') { console.error(`сцены «${scene.shot}» нет; есть: Cube`); process.exit(3) }
await new Promise((r) => setTimeout(r, 200)) // чтобы было что списывать: кредит — секунда карты
writeFileSync(join(arg('--out')!, 'video.mp4'), `mp4-заглушка ${job.params.format} ${job.params.quality}`)
