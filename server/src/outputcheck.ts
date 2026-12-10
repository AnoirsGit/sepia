// Шаг 13в: проверка результата по самому файлу. «Готово» от ComfyUI — слова исполнителя; итог — файл. Он бывает пустым,
// битым, чёрным, не того размера, короче входа или просто растянутым входом, а статус при этом зелёный: ложный успех
// (урок agent-execution/06, п. 2). Здесь файл открывается и сверяется с постусловиями пайплайна (`expect`).
//
// Исходов два, а не один: `bad` — постусловие не выполнено (шаг станет `failed` с `bad_output`); `skipped` — проверить
// не смогли (нет ffmpeg, ffmpeg споткнулся на огромном файле). «Не смог узнать» — не «плохо» (книга «Тихий отказ»,
// п. 2.4): из-за нашей проверки годный результат не роняется, а пропущенное называется в журнале воркера.
//
// Порядок — от дешёвого к дорогому: размер файла → заголовок (размеры, длительность, звук — без раскодирования кадров)
// → один кадр через ffmpeg (чёрный ли) → сравнение со входом (не копия ли). Не сошлось раньше — дальше не смотрим.
import { execFile } from 'node:child_process'
import { open } from 'node:fs/promises'
import type { OutputExpect } from '../../shared/types.ts'
import { imageSize } from './imagesize.ts'
import { checkImageBytes } from './imagecheck.ts'
import { probeStreams } from './probe.ts'

export interface CheckFile { path: string; kind: 'image' | 'video' }
export interface Checked { bad: string[]; skipped: string[] }
export interface Tools { ffmpeg: string; ffprobe: string }

const TOOLS: Tools = { ffmpeg: 'ffmpeg', ffprobe: 'ffprobe' }
const DEFAULT_TOLERANCE = 0.02

// Пороги. Яркость — 0..255; числа подобраны на картинках и видео теста (server/test/outputcheck.test.ts), смысл — в шаге 13в.
const FLAT_SD = 2 // разброс яркости кадра, уменьшенного до 64×64, ниже этого — кадр одного цвета
const DARK = 16 // такой кадр со средней яркостью ниже — «чёрный», выше — «одного цвета»
const SAME_SSIM = 0.999 // выход, уменьшенный до размера входа, совпадает со входом
const SHARPER = 1.1 // мелких перепадов во столько раз больше, чем у простого растяжения входа, — модель что-то добавила
const MIN_DETAIL = 0.5 // мелких перепадов меньше — картинка гладкая: заливка, или вход, копию которого от работы не отличить
const CROP = 512 // резкость меряется на центральном куске выхода: огромную картинку целиком читать незачем

/** Что видно по заголовку: размеры, длина, частота кадров, звук. */
interface Shape { width: number; height: number; seconds: number | null; fps: number | null; audio: boolean }

const num = (n: number, digits = 2) => String(Number(n.toFixed(digits))).replace('.', ',')
const near = (a: number, b: number, tol: number) => Math.abs(a - b) <= tol * b
/** Середина видео — кадр, по которому судим; у картинки кадр один. */
const mid = (s: Shape) => (s.seconds ? s.seconds / 2 : null)

/** Начало файла: размер картинки лежит в заголовке, у JPEG — после EXIF, поэтому с запасом. */
async function head(path: string): Promise<Uint8Array> {
  const f = await open(path, 'r')
  try {
    const b = Buffer.alloc(1 << 20)
    const { bytesRead } = await f.read(b, 0, b.length, 0)
    return b.subarray(0, bytesRead)
  } finally {
    await f.close()
  }
}

async function shapeOf(f: CheckFile, bytes: Uint8Array | null, tools: Tools): Promise<Shape | 'no_tool' | 'unreadable'> {
  if (f.kind === 'image') {
    const s = imageSize(bytes ?? (await head(f.path).catch(() => new Uint8Array())))
    return s ? { ...s, seconds: null, fps: null, audio: false } : 'unreadable'
  }
  const v = await probeStreams(f.path, tools.ffprobe)
  if (typeof v === 'string') return v
  if (!v.width || !v.height || !v.seconds) return 'unreadable'
  return { width: v.width, height: v.height, seconds: v.seconds, fps: v.fps, audio: v.audio }
}

/**
 * Один кадр в сером виде, байт на пиксель. `vf` — что сделать с кадром (уменьшить, растянуть, вырезать); `at` — с какой
 * секунды видео. 'no_tool' — ffmpeg нет, 'failed' — ffmpeg не справился.
 */
function grayFrame(path: string, vf: string, at: number | null, tools: Tools): Promise<Buffer | 'no_tool' | 'failed'> {
  const args = ['-nostdin', '-v', 'error', ...(at !== null ? ['-ss', String(at)] : []), '-i', path, '-frames:v', '1', '-vf', `format=gray,${vf}`, '-f', 'rawvideo', '-']
  return new Promise((resolve) => {
    execFile(tools.ffmpeg, args, { encoding: 'buffer', timeout: 60_000, maxBuffer: 64 << 20 }, (err, stdout) => {
      if (err) return resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_tool' : 'failed')
      resolve(stdout.length ? stdout : 'failed')
    })
  })
}

/**
 * SSIM (структурное сходство, 1 — одинаковые) кадра выхода, уменьшенного до w×h усреднением, и кадра входа. Считает
 * фильтр `ssim` ffmpeg; итог — число после «All:» в его отчёте.
 */
function ssimOf(out: string, outAt: number | null, input: string, inAt: number | null, w: number, h: number, tools: Tools): Promise<number | 'no_tool' | 'failed'> {
  const seek = (at: number | null) => (at !== null ? ['-ss', String(at)] : [])
  const args = ['-nostdin', '-hide_banner', '-nostats', ...seek(outAt), '-i', out, ...seek(inAt), '-i', input,
    '-lavfi', `[0:v]format=gray,scale=${w}:${h}:flags=area[a];[1:v]format=gray[b];[a][b]ssim`, '-frames:v', '1', '-f', 'null', '-']
  return new Promise((resolve) => {
    execFile(tools.ffmpeg, args, { timeout: 60_000, maxBuffer: 4 << 20 }, (err, _stdout, stderr) => {
      if (err) return resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'no_tool' : 'failed')
      const m = /All:([0-9.]+)/.exec(String(stderr))
      resolve(m ? Number(m[1]) : 'failed')
    })
  })
}

/** Средняя яркость и её разброс (стандартное отклонение). */
function spread(b: Buffer): { mean: number; sd: number } {
  let sum = 0
  for (const v of b) sum += v
  const mean = sum / b.length
  let sq = 0
  for (const v of b) sq += (v - mean) ** 2
  return { mean, sd: Math.sqrt(sq / b.length) }
}

/**
 * Мелкие перепады: средняя разница яркости соседних пикселей. Простое растяжение — соседними пикселями, билинейно,
 * бикубикой — её почти не меняет (перепад между исходными пикселями только размазывается), новые детали её растят.
 */
function detail(b: Buffer, w: number, h: number): number {
  let sum = 0
  let n = 0
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (x + 1 < w) { sum += Math.abs(b[i]! - b[i + 1]!); n++ }
      if (y + 1 < h) { sum += Math.abs(b[i]! - b[i + w]!); n++ }
    }
  }
  return n ? sum / n : 0
}

/** Сверки «как у входа» по заголовкам. Вход мог лежать боком (EXIF снимка, поворот видео) — годятся обе его ориентации. */
function againstInput(e: OutputExpect, o: Shape, i: Shape, tol: number): string[] {
  const bad: string[] = []
  const sides: Array<[number, number]> = [[i.width, i.height], [i.height, i.width]]
  if (e.scale !== undefined) {
    const scales = Array.isArray(e.scale) ? e.scale : [e.scale]
    if (!sides.some(([w, h]) => scales.some((k) => near(o.width / w, k, tol) && near(o.height / h, k, tol)))) {
      bad.push(`размер ${o.width}×${o.height}, а ждали вход ${i.width}×${i.height}, увеличенный ×${scales.join(' или ×')}`)
    }
  }
  if (e.aspect && !sides.some(([w, h]) => near(o.width / o.height, w / h, tol))) bad.push(`пропорции ${o.width}×${o.height} не как у входа ${i.width}×${i.height}`)
  if (e.durationFromInput && o.seconds !== null && i.seconds !== null) {
    // Допуск — доля длины, но не меньше двух кадров: контейнер округляет длину до кадра, звук бывает длиннее картинки.
    const slack = Math.max(tol * i.seconds, 2 / (i.fps ?? 25))
    if (Math.abs(o.seconds - i.seconds) > slack) bad.push(`${o.seconds < i.seconds ? 'короче' : 'длиннее'} входа: ${num(o.seconds)} с против ${num(i.seconds)} с`)
    if (o.fps && i.fps && !near(o.fps, i.fps, tol)) bad.push(`частота кадров ${num(o.fps)} к/с, а у входа ${num(i.fps)}`)
  }
  if (e.hasAudio === 'input' && i.audio && !o.audio) bad.push('звук потерян: во входе он есть, в выходе нет')
  return bad
}

/**
 * Не чёрный и не одного цвета — если вход сам не такой (белый лист честно увеличивается в белый лист). Разброс яркости
 * меряется на кадре, уменьшенном до 64×64. Уменьшение усредняет мелкий узор в ровный серый, поэтому «одного цвета»
 * подтверждается ещё на центральном куске в полном размере: в нём не должно быть и мелких перепадов.
 */
async function notFlat(out: CheckFile, o: Shape, input: CheckFile | null, i: Shape | null, tools: Tools, r: Checked): Promise<void> {
  const g = await grayFrame(out.path, 'scale=64:64:flags=area', mid(o), tools)
  if (typeof g === 'string') { r.skipped.push(g === 'no_tool' ? 'нет ffmpeg: чёрный ли кадр — не проверено' : 'ffmpeg не прочёл кадр: чёрный ли он — не проверено'); return }
  const s = spread(g)
  if (s.sd >= FLAT_SD) return
  const cw = Math.min(o.width, CROP)
  const ch = Math.min(o.height, CROP)
  const crop = await grayFrame(out.path, `crop=${cw}:${ch}`, mid(o), tools)
  if (typeof crop !== 'string' && crop.length === cw * ch && detail(crop, cw, ch) >= MIN_DETAIL) return // мелкий узор, а не заливка
  if (input && i) {
    const gi = await grayFrame(input.path, 'scale=64:64:flags=area', mid(i), tools)
    if (typeof gi !== 'string' && spread(gi).sd < FLAT_SD) return
  }
  r.bad.push(s.mean < DARK
    ? `выход чёрный: средняя яркость ${num(s.mean, 1)} из 255, разброс ${num(s.sd, 1)}`
    : `выход одного цвета: яркость ${num(s.mean, 1)} из 255, разброс ${num(s.sd, 1)}`)
}

/**
 * Не растянутая копия входа. Работа апскейлера — добавить мелкие детали, которых во входе нет. Два признака того, что
 * работы не было, и нужны оба: (1) выход, уменьшенный обратно до размера входа, совпадает со входом (SSIM ≥ 0,999);
 * (2) мелких перепадов в выходе не больше, чем в простом растяжении входа бикубикой. Одного (1) мало: честный апскейл
 * тоже почти совпадает со входом после уменьшения — отличает его (2), резкость.
 */
async function notCopy(out: CheckFile, o: Shape, input: CheckFile, i: Shape, tools: Tools, r: Checked): Promise<void> {
  const ssim = await ssimOf(out.path, mid(o), input.path, mid(i), i.width, i.height, tools)
  if (typeof ssim === 'string') { r.skipped.push(ssim === 'no_tool' ? 'нет ffmpeg: не копия ли входа — не проверено' : 'ffmpeg не сравнил выход со входом: не копия ли — не проверено'); return }
  if (ssim < SAME_SSIM) return
  const cw = Math.min(o.width, CROP)
  const ch = Math.min(o.height, CROP)
  const a = await grayFrame(out.path, `crop=${cw}:${ch}`, mid(o), tools)
  const b = await grayFrame(input.path, `scale=${o.width}:${o.height}:flags=bicubic,crop=${cw}:${ch}`, mid(i), tools)
  if (typeof a === 'string' || typeof b === 'string' || a.length !== cw * ch || b.length !== cw * ch) { r.skipped.push('ffmpeg не вырезал кусок для резкости: не копия ли входа — не проверено'); return }
  const base = detail(b, cw, ch)
  if (base < MIN_DETAIL) { r.skipped.push('вход гладкий, без мелких деталей: копию от работы не отличить'); return }
  const ratio = detail(a, cw, ch) / base
  if (ratio <= SHARPER) r.bad.push(`выход — растянутый вход: уменьшенный обратно, он совпадает со входом (SSIM ${num(ssim, 4)}), а мелких деталей в нём ${num(ratio)} от простого растяжения — модель ничего не добавила`)
}

/**
 * Проверить выход шага. Без `expect` — одно правило: файл не пустой. `out.path` читается, только если `expect` есть и файл
 * не пустой; `input` — входной файл шага (null — сверки «как у входа» пропускаются и называются). `files` — сколько файлов
 * отдала задача (null — неизвестно: файл подобран в output после перезапуска ComfyUI).
 */
export async function checkOutput(
  expect: OutputExpect | undefined, out: CheckFile & { bytes: Uint8Array }, input: CheckFile | null,
  opts: { files?: number | null; tools?: Tools } = {},
): Promise<Checked> {
  const tools = opts.tools ?? TOOLS
  const r: Checked = { bad: [], skipped: [] }
  if (out.bytes.length === 0) { r.bad.push('файл пустой: 0 байт'); return r }
  if (!expect) return r
  const tol = expect.tolerance ?? DEFAULT_TOLERANCE
  if (expect.count !== undefined && opts.files != null && opts.files !== expect.count) r.bad.push(`файлов ${opts.files}, а ждали ${expect.count}`)

  // 1. Файл открывается и цел.
  const o = await shapeOf(out, out.bytes, tools)
  if (o === 'no_tool') { r.skipped.push('нет ffprobe: видео не открыто, сверки не сделаны'); return r }
  if (o === 'unreadable') { r.bad.push(out.kind === 'video' ? 'файл не открывается как видео' : 'файл не открывается как картинка (не PNG, JPEG или WebP)'); return r }
  if (out.kind === 'image') {
    const broken = await checkImageBytes(out.bytes)
    if (broken) { r.bad.push(`файл битый: ${broken}`); return r }
  }

  // 2. Заголовки: размеры, длина, частота кадров, звук.
  if (expect.minWidth !== undefined && o.width < expect.minWidth) r.bad.push(`ширина ${o.width} px, а нужно не меньше ${expect.minWidth}`)
  if (expect.hasAudio === true && !o.audio) r.bad.push('звука нет, а он обязателен')
  const withInput = Boolean(expect.aspect || expect.scale !== undefined || expect.durationFromInput || expect.hasAudio === 'input' || expect.notIdenticalToInput)
  let i: Shape | null = null
  if (input && (withInput || expect.notBlack)) {
    const s = await shapeOf(input, null, tools)
    if (typeof s !== 'string') i = s
    else if (withInput) r.skipped.push(s === 'no_tool' ? 'нет ffprobe: вход не открыт, сверки с ним не сделаны' : 'вход не открылся: сверки с ним не сделаны')
  } else if (withInput) r.skipped.push('входного файла нет: сверки с ним не сделаны')
  if (i) r.bad.push(...againstInput(expect, o, i, tol))
  if (r.bad.length) return r // размер уже не тот — пиксели смотреть незачем

  // 3. Пиксели: один кадр через ffmpeg.
  if (expect.notBlack) await notFlat(out, o, input, i, tools, r)
  if (expect.notIdenticalToInput && input && i && !r.bad.length) await notCopy(out, o, input, i, tools, r)
  return r
}
