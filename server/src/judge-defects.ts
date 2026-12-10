// Синтетический брак: годную картинку портит ffmpeg, поэтому про каждый файл известно, плохой он или нет.
// Только читает исходники; всё пишет в указанную папку.
import { execFileSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { extname, join } from 'node:path'
import type { Label, ManifestItem } from './judge-metrics.ts'

export interface Defect { kind: string; ext: string; args: (rnd: () => number) => string[] }

const gibberish = (rnd: () => number) => Array.from({ length: 14 }, () => 'QWXZKJVHBGFDSPLM0123456789'[Math.floor(rnd() * 26)]).join('')

// -vf строится от размеров кадра внутри самого ffmpeg, поэтому не нужен ffprobe.
export const DEFECTS: Defect[] = [
  { kind: 'blur', ext: '.png', args: () => ['-vf', 'boxblur=40:3'] },
  { kind: 'black', ext: '.png', args: () => ['-vf', 'lutrgb=r=0:g=0:b=0'] },
  { kind: 'flat', ext: '.png', args: () => ['-vf', 'lutrgb=r=128:g=128:b=128'] },
  // Неверные пропорции: остаётся полоса в четверть высоты, а не кадр.
  { kind: 'crop', ext: '.png', args: () => ['-vf', 'crop=iw:ih/4'] },
  { kind: 'jpeg', ext: '.jpg', args: () => ['-q:v', '31'] },
  { kind: 'color', ext: '.png', args: () => ['-vf', 'colorchannelmixer=rr=0:rg=0:rb=1:gr=1:gg=0:gb=0:br=0:bg=1:bb=0,hue=h=120:s=1.8'] },
  { kind: 'noise', ext: '.png', args: () => ['-vf', 'noise=alls=50:allf=t+u'] },
  { kind: 'half', ext: '.png', args: () => ['-vf', 'drawbox=x=iw/2:y=0:w=iw/2:h=ih:color=black:t=fill'] },
  { kind: 'text', ext: '.png', args: (rnd) => ['-vf', `drawtext=text='${gibberish(rnd)}':fontsize=h/7:fontcolor=white:borderw=5:bordercolor=black:x=(w-tw)/2:y=(h-th)/2`] },
]

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function shuffled<T>(xs: T[], rnd: () => number): T[] {
  const a = [...xs]
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j]!, a[i]!] }
  return a
}

const ffmpeg = (args: string[]) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] })

/** Применяет брак к одному файлу; возвращает имя результата. Размер сначала ужимается до 768 по длинной стороне. */
export function makeDefect(src: string, outDir: string, name: string, d: Defect, rnd: () => number): string {
  const file = `${name}__${d.kind}${d.ext}`
  const args = d.args(rnd)
  const vf = args.indexOf('-vf')
  const shrink = "scale='if(gt(iw,ih),min(768,iw),-2)':'if(gt(iw,ih),-2,min(768,ih))'"
  if (vf >= 0) args[vf + 1] = `${shrink},${args[vf + 1]}`
  else args.unshift('-vf', shrink)
  ffmpeg(['-i', src, '-frames:v', '1', ...args, join(outDir, file)])
  return file
}

export interface MakeOptions { srcDir: string; outDir: string; good: number; perKind: number; seed: number }

export function listPictures(dir: string): string[] {
  return readdirSync(dir).filter((f) => extname(f).toLowerCase() === '.png').sort()
}

export function makeSet(o: MakeOptions): ManifestItem[] {
  const rnd = mulberry32(o.seed)
  const pics = shuffled(listPictures(o.srcDir), rnd)
  if (pics.length === 0) throw new Error(`в ${o.srcDir} нет png`)
  mkdirSync(o.outDir, { recursive: true })
  const items: ManifestItem[] = []
  const shrink = "scale='if(gt(iw,ih),min(768,iw),-2)':'if(gt(iw,ih),-2,min(768,ih))'"
  const goodPics = pics.slice(0, o.good)
  // Брак берём из остальных картинок (по кругу, если их мало), чтобы годное и испорченное не были одним кадром.
  const rest = pics.length > o.good ? pics.slice(o.good) : pics
  goodPics.forEach((p, i) => {
    const id = `g${String(i).padStart(3, '0')}.png`
    ffmpeg(['-i', join(o.srcDir, p), '-frames:v', '1', '-vf', shrink, join(o.outDir, id)])
    items.push({ id, file: id, label: 'good' as Label, kind: 'original', source: p })
  })
  let c = 0
  for (const d of DEFECTS) for (let i = 0; i < o.perKind; i++, c++) {
    const p = rest[c % rest.length]!
    const file = makeDefect(join(o.srcDir, p), o.outDir, `b${String(c).padStart(3, '0')}`, d, rnd)
    items.push({ id: file, file, label: 'bad', kind: d.kind, source: p })
  }
  writeFileSync(join(o.outDir, 'manifest.json'), JSON.stringify({ version: 1, seed: o.seed, items }, null, 2) + '\n')
  return items
}

export function readManifest(path: string): ManifestItem[] {
  return (JSON.parse(readFileSync(path, 'utf8')) as { items: ManifestItem[] }).items
}

