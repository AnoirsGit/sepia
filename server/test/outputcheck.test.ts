// Шаг 13в: проверка выхода по самому файлу (docs/steps/13c-output-check.md). Файлы настоящие: картинки собираются здесь
// (grayPng), видео делает ffmpeg из генератора testsrc2. ComfyUI и карта не участвуют. Без ffmpeg на машине проверки
// пикселей пропускаются — тест пропускается тоже, кроме того, что как раз про «ffmpeg нет».
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cp, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkOutput, type CheckFile } from '../src/outputcheck.ts'
import { loadPipelines } from '../src/pipelines.ts'
import type { OutputExpect } from '../../shared/types.ts'
import { grayPng, repoPipelines, smooth, texture } from './helpers.ts'

let dir: string
const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); execFileSync('ffprobe', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()
const NO_FFMPEG = 'на машине нет ffmpeg или ffprobe'

/** Записать картинку и вернуть её как выход шага (с байтами) или как вход (без них). */
async function file(name: string, buf: Buffer): Promise<CheckFile & { bytes: Uint8Array }> {
  const path = join(dir, name)
  await writeFile(path, buf)
  return { path, kind: name.endsWith('.mp4') ? 'video' : 'image', bytes: buf }
}
const nearest4 = (f: (x: number, y: number) => number) => (x: number, y: number) => f(Math.floor(x / 4), Math.floor(y / 4))
/** Годный ×4: растянутый вход плюс мелкая шахматка ±30 — деталь, которой во входе нет (в среднем по клетке 4×4 — ноль). */
const detailed4 = (f: (x: number, y: number) => number) => (x: number, y: number) => f(Math.floor(x / 4), Math.floor(y / 4)) + ((x + y) % 2 ? 30 : -30)
const ff = (...args: string[]) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args])

let input: CheckFile
let smoothIn: CheckFile
let videoIn: CheckFile
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'sepia-check-'))
  input = await file('in.png', grayPng(32, 24, texture))
  smoothIn = await file('smooth.png', grayPng(32, 24, smooth))
  if (!hasFfmpeg) return
  // Входное видео: 2 с, 24 к/с, 64×48, со звуком. Выходы — из него же, как их сделал бы апскейл и как он ошибается.
  const v = (name: string) => join(dir, name)
  ff('-f', 'lavfi', '-i', 'testsrc2=size=64x48:rate=24:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', v('in.mp4'))
  const up = ['-vf', 'scale=128:96:flags=neighbor,noise=alls=40:allf=t', '-c:v', 'libx264', '-pix_fmt', 'yuv420p']
  ff('-i', v('in.mp4'), ...up, '-c:a', 'copy', v('good.mp4'))
  ff('-i', v('in.mp4'), '-t', '1', ...up, '-c:a', 'copy', v('short.mp4'))
  ff('-i', v('in.mp4'), ...up, '-an', v('mute.mp4'))
  ff('-i', v('in.mp4'), '-vf', 'scale=128:96:flags=neighbor,noise=alls=40:allf=t,fps=12', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'copy', v('fps12.mp4'))
  ff('-f', 'lavfi', '-i', 'color=black:size=128x96:rate=24:duration=2', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', v('black.mp4'))
  videoIn = { path: v('in.mp4'), kind: 'video' }
})

const video = async (name: string) => ({ path: join(dir, name), kind: 'video' as const, bytes: await readFile(join(dir, name)) })
const UPSCALE: OutputExpect = { count: 1, scale: [2, 4], notBlack: true, notIdenticalToInput: true, tolerance: 0.01 }

test('без expect проверяется одно: файл не пустой; с expect файл должен открываться', async () => {
  assert.match((await checkOutput(undefined, await file('empty.png', Buffer.alloc(0)), input)).bad.join(), /пустой: 0 байт/)
  assert.deepEqual((await checkOutput(undefined, await file('junk.png', Buffer.from('обрыв')), input)).bad, [], 'без постусловий мусор проходит: как до шага 13в')
  assert.match((await checkOutput(UPSCALE, await file('junk2.png', Buffer.from('обрыв')), input)).bad.join(), /не открывается как картинка/)
  const png = grayPng(128, 96, detailed4(texture))
  assert.match((await checkOutput(UPSCALE, await file('cut.png', png.subarray(0, png.length - 20)), input)).bad.join(), /битый/)
  assert.match((await checkOutput(UPSCALE, await file('empty2.png', Buffer.alloc(0)), input)).bad.join(), /пустой: 0 байт/)
})

test('размеры: не во столько раз, не те пропорции, уже порога, не столько файлов — bad; ×2, ×4 и поворот на 90° годны', async (t) => {
  if (!hasFfmpeg) return t.skip(NO_FFMPEG)
  const ok = async (name: string, w: number, h: number, e: OutputExpect = UPSCALE) => (await checkOutput(e, await file(name, grayPng(w, h, detailed4(texture))), input, { files: 1 })).bad
  assert.deepEqual(await ok('x4.png', 128, 96), [])
  assert.deepEqual(await ok('x2.png', 64, 48), [])
  assert.deepEqual(await ok('turned.png', 96, 128), [], 'телефонный снимок лежит боком: ComfyUI поворачивает его при чтении')
  assert.match((await ok('x3.png', 100, 100)).join(), /100×100.*32×24.*×2 или ×4/)
  assert.match((await ok('square.png', 128, 128, { aspect: true, tolerance: 0.04 })).join(), /пропорции/)
  assert.deepEqual(await ok('wide.png', 128, 96, { aspect: true, tolerance: 0.04 }), [])
  assert.match((await ok('narrow.png', 128, 96, { minWidth: 512 })).join(), /не меньше 512/)
  const two = await checkOutput(UPSCALE, await file('one-of-two.png', grayPng(128, 96, detailed4(texture))), input, { files: 2 })
  assert.match(two.bad.join(), /файлов 2, а ждали 1/)
})

test('чёрный и одноцветный выход — bad_output; одноцветный вход даёт одноцветный выход — это годно', async (t) => {
  if (!hasFfmpeg) return t.skip(NO_FFMPEG)
  assert.match((await checkOutput(UPSCALE, await file('black.png', grayPng(128, 96, () => 0)), input)).bad.join(), /чёрный/)
  assert.match((await checkOutput(UPSCALE, await file('flat.png', grayPng(128, 96, () => 140)), input)).bad.join(), /одного цвета/)
  // Мелкая шахматка в уменьшенном кадре усредняется в ровный серый — но это узор, а не заливка: кусок в полном размере это видит.
  assert.deepEqual((await checkOutput({ notBlack: true }, await file('fine.png', grayPng(128, 96, (x, y) => ((x + y) % 2 ? 190 : 60))), input)).bad, [])
  const flatIn = await file('flat-in.png', grayPng(32, 24, () => 140))
  assert.deepEqual((await checkOutput({ notBlack: true }, await file('flat-out.png', grayPng(128, 96, () => 141)), flatIn)).bad, [], 'вход сам одного цвета')
})

test('растянутая копия входа — bad_output: соседними пикселями и бикубикой; выход с новыми деталями годен', async (t) => {
  if (!hasFfmpeg) return t.skip(NO_FFMPEG)
  assert.match((await checkOutput(UPSCALE, await file('near.png', grayPng(128, 96, nearest4(texture))), input)).bad.join(), /растянутый вход.*SSIM/)
  ff('-i', smoothIn.path, '-vf', 'scale=128:96:flags=bicubic', '-pix_fmt', 'gray', join(dir, 'bicubic.png'))
  assert.match((await checkOutput(UPSCALE, await file('bicubic.png', await readFile(join(dir, 'bicubic.png'))), smoothIn)).bad.join(), /растянутый вход/)
  // Деталь с нулевым средним по клетке 4×4: уменьшенный выход совпадает со входом (SSIM = 1), но он резче — работа была.
  assert.deepEqual((await checkOutput(UPSCALE, await file('good.png', grayPng(128, 96, detailed4(texture))), input)).bad, [])
  assert.deepEqual((await checkOutput(UPSCALE, await file('good-smooth.png', grayPng(128, 96, detailed4(smooth))), smoothIn)).bad, [])
  // Граница, записанная в шаге: бикубическая копия входа с шумом на уровне пикселя уменьшается обратно с SSIM ≈ 0,995 —
  // ниже порога. Это пропуск, а не ложное срабатывание: порог выбран так, чтобы не ронять годное.
  ff('-i', input.path, '-vf', 'scale=128:96:flags=bicubic', '-pix_fmt', 'gray', join(dir, 'bicubic-noisy.png'))
  assert.deepEqual((await checkOutput(UPSCALE, await file('bicubic-noisy.png', await readFile(join(dir, 'bicubic-noisy.png'))), input)).bad, [])
})

test('видео: короче входа, другая частота кадров, потерян звук, чёрное — bad_output; годное проходит', async (t) => {
  if (!hasFfmpeg) return t.skip(NO_FFMPEG)
  const e: OutputExpect = { count: 1, scale: [2, 4], durationFromInput: true, hasAudio: 'input', notBlack: true, notIdenticalToInput: true, tolerance: 0.01 }
  assert.deepEqual((await checkOutput(e, await video('good.mp4'), videoIn, { files: 1 })).bad, [])
  assert.match((await checkOutput(e, await video('short.mp4'), videoIn)).bad.join(), /короче входа: 1(,\d+)? с против 2 с/)
  assert.match((await checkOutput(e, await video('fps12.mp4'), videoIn)).bad.join(), /частота кадров 12.*24/)
  assert.match((await checkOutput(e, await video('mute.mp4'), videoIn)).bad.join(), /звук потерян/)
  assert.match((await checkOutput(e, await video('black.mp4'), videoIn)).bad.join(), /чёрный/)
  assert.match((await checkOutput({ hasAudio: true }, await video('mute.mp4'), null)).bad.join(), /звука нет/)
  assert.match((await checkOutput(e, await file('fake.mp4', Buffer.from('не видео')), videoIn)).bad.join(), /не открывается как видео/)
})

test('ffmpeg и ffprobe нет — «не смог узнать», а не bad_output: проверки пропущены и названы', async () => {
  const tools = { ffmpeg: join(dir, 'нет-ffmpeg'), ffprobe: join(dir, 'нет-ffprobe') }
  const black = await checkOutput(UPSCALE, await file('black-no-tools.png', grayPng(128, 96, () => 0)), input, { tools })
  assert.deepEqual(black.bad, [], 'чёрный ли файл — узнать нечем; это не повод ронять шаг')
  assert.match(black.skipped.join(), /ffmpeg/)
  // Размер картинки читается из заголовка без ffmpeg: эта сверка работает и так.
  assert.match((await checkOutput(UPSCALE, await file('x3-no-tools.png', grayPng(100, 100, texture)), input, { tools })).bad.join(), /100×100/)
  const v = await checkOutput({ durationFromInput: true }, await file('v-no-tools.mp4', Buffer.from('что-то')), { path: join(dir, 'in.mp4'), kind: 'video' }, { tools })
  assert.deepEqual(v.bad, [])
  assert.match(v.skipped.join(), /ffprobe/)
})

test('загрузчик: expect с опечаткой, сверкой со входом без файла-параметра или длительностью у картинки — пайплайн пропущен; четыре пайплайна несут expect', async () => {
  const c = await loadPipelines(repoPipelines)
  assert.deepEqual(c.problems, [])
  for (const id of ['upscale', 'upscale-video', 'seedvr2-video', 'style-edit']) assert.ok(c.items.get(id)!.pipeline.expect, `у «${id}» есть expect`)
  assert.equal(c.items.get('seedvr2-video')!.pipeline.params.some((p) => p.type === 'seed'), true, 'у SeedVR2 есть сид — повтор возможен')
  const work = await mkdtemp(join(tmpdir(), 'sepia-expect-'))
  const base = JSON.parse(await readFile(join(repoPipelines, 'upscale', 'pipeline.json'), 'utf8'))
  const put = async (id: string, expect: unknown, patch: Record<string, unknown> = {}) => {
    await cp(join(repoPipelines, 'upscale'), join(work, id), { recursive: true })
    await writeFile(join(work, id, 'pipeline.json'), JSON.stringify({ ...base, id, task: undefined, choices: undefined, expect, ...patch }))
  }
  await put('typo', { notBlak: true })
  await put('durimg', { durationFromInput: true })
  await put('noinput', { scale: 2 }, { params: base.params.filter((p: { type: string }) => p.type !== 'image'), each: undefined })
  await put('badtol', { tolerance: 2 })
  await put('fine', { notBlack: true, count: 1 })
  const bad = await loadPipelines(work)
  assert.deepEqual([...bad.items.keys()], ['fine'])
  const text = bad.problems.join('\n')
  assert.match(text, /«typo» пропущен.*notBlak/)
  assert.match(text, /«durimg» пропущен.*durationFromInput.*видео/)
  assert.match(text, /«noinput» пропущен.*scale.*входного файла/)
  assert.match(text, /«badtol» пропущен.*tolerance/)
})
