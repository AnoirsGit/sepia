// Картинки в едином стиле: герои в промпте, проверка промпта, очередь ComfyUI, оценка и перерисовка брака,
// картинка фоном под кирпичами и карта глубины для параллакса.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkLessonArt } from '../src/art/check.ts'
import { buildGraph, expandPrompt, lintPrompt, waitQueueEmpty, type ArtStyle } from '../src/art/comfy.ts'
import { rateImage, seedFor, verdict, type ArtManifest } from '../src/art/manifest.ts'
import type { FilmProps, LessonManifest, PlatformProfile, RunCommand, VoiceTrack } from '../src/contract.ts'
import { planFilm } from '../src/film/plan.ts'
import { makeVideo } from '../src/make.ts'
import { silenceProvider } from '../src/voice/silence.ts'
import graphJson from '../art/krea2-t2i.api.json' with { type: 'json' }
import styleJson from '../art/style.json' with { type: 'json' }
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const style: ArtStyle = styleJson
const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson
const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson
const id = 'fixtures/demo-lesson'

test('герои: {имя} → одно и то же описание из стиля; неизвестный герой — ошибка', () => {
  const names = Object.keys(style.characters)
  assert.ok(names.length > 0)
  const first = names[0]!
  assert.equal(expandPrompt(`{${first}} at a desk.`, style), `${style.characters[first]} at a desk.`)
  assert.throws(() => expandPrompt('{кот} at a desk.', style), /неизвестный герой \{кот\}/)
  const graph = buildGraph(graphJson, style, { prompt: `{${first}} waits.`, seed: 3 }, 'x')
  const positive = Object.values(graph).find((n) => n._meta?.title === 'Positive')!.inputs.text as string
  assert.ok(positive.includes(style.characters[first]!))
  assert.ok(!positive.includes('{'))
})

test('промпт: без просьб о тексте и кавычек — генератор их напишет с ошибками', () => {
  assert.deepEqual(lintPrompt('A darkroom at night, one enlarger glowing amber.'), [])
  assert.match(lintPrompt('A sign that says "queue" on the wall.').join(' '), /кавычки/)
  assert.match(lintPrompt('A poster with the word duplicate.').join(' '), /текст/)
  assert.match(lintPrompt('Тёмная комната.').join(' '), /по-английски/)
})

test('очередь ComfyUI: не пустая — ждём, пустая — идём; /interrupt и /free не зовём', async () => {
  const calls: string[] = []
  let busy = 2
  const fake = (async (url: string) => {
    calls.push(url.replace('http://comfy', ''))
    const left = busy-- > 0
    return Response.json({ queue_running: left ? [[1]] : [], queue_pending: [] })
  }) as typeof fetch
  const waited = await waitQueueEmpty('http://comfy', { fetch: fake, pollMs: 1 })
  assert.equal(waited, 3)
  assert.ok(calls.every((c) => c === '/queue'))
  busy = 1000
  await assert.rejects(waitQueueEmpty('http://comfy', { fetch: fake, pollMs: 1, timeoutMs: 5 }), /очередь ComfyUI занята/)
})

test('оценка: брак ниже 4 уходит в историю и меняет seed, хорошая остаётся', () => {
  const m: ArtManifest = { version: 1, images: { 'a.png': { scene: '3', key: 'k1', seed: 5, prompt: 'p', seconds: 90 } } }
  assert.deepEqual(verdict(m, ['a.png', 'b.png']), { unrated: ['a.png'], rejected: [], missing: ['b.png'] })
  assert.equal(seedFor(m, 'a.png', 5), 5)
  rateImage(m, 'a.png', 2, 'проступили буквы на стене')
  assert.equal(m.images['a.png']!.fit, 2)
  assert.deepEqual(verdict(m, ['a.png']).rejected, ['a.png'])
  // Брак: следующий прогон рисует с другим seed, а старая попытка — в истории.
  const next = seedFor(m, 'a.png', 5)
  assert.notEqual(next, 5)
  assert.equal(seedFor(m, 'a.png', 5), next, 'тот же брак — тот же новый seed: повтор команды ничего не меняет')
  assert.throws(() => rateImage(m, 'a.png', 7, ''), /оценка — от 1 до 5/)
  assert.throws(() => rateImage(m, 'нет.png', 4, ''), /нет картинки/)
})

test('картинка фоном: не бит, а подложка сцены; одна на сцену; карта глубины — путь в public-папке', () => {
  const art = checkLessonArt(
    {
      version: 1,
      lessonId: id,
      scenes: {
        '1': [{ kind: 'image', file: 'bg.png', placement: 'background', prompt: 'A darkroom.' }, { kind: 'terms', terms: ['a'] }],
        '2': { kind: 'image', file: 'hook.png', placement: 'full' },
      },
    },
    id,
  )
  const bad = (scenes: unknown, message: RegExp) => assert.throws(() => checkLessonArt({ version: 1, lessonId: id, scenes }, id), message)
  bad({ '1': { kind: 'image', file: 'a.png', placement: 'side' } }, /«placement» — full или background/)
  bad({ '1': [{ kind: 'image', file: 'a.png', placement: 'background' }, { kind: 'image', file: 'b.png', placement: 'background' }] }, /одна картинка фоном/)

  const withDepth = structuredClone(art)
  ;(withDepth.scenes['1'] as { depth?: string }[])[0]!.depth = 'bg.depth.png'
  const props = planFilm({ manifest, voice, profile: youtube, reel: null, art: withDepth })
  assert.deepEqual(props.scenes[0].backdrop, { file: 'art/bg.png', depth: 'art/bg.depth.png' })
  assert.deepEqual(props.scenes[0].art, [{ kind: 'terms', terms: ['a'] }])
  assert.equal(props.scenes[1].backdrop, undefined)
  assert.deepEqual(props.scenes[1].art, [{ kind: 'image', file: 'art/hook.png', placement: 'full' }])
  // Сцена, где фон — единственная запись, не теряет кадр из описания.
  const only = checkLessonArt({ version: 1, lessonId: id, scenes: { '1': { kind: 'image', file: 'bg.png', placement: 'background' } } }, id)
  const p1 = planFilm({ manifest, voice, profile: reels, reel: null, art: only }).scenes[0]
  assert.deepEqual(p1.backdrop, { file: 'art/bg.png' })
  assert.ok(p1.art.length > 0 && p1.art.every((b) => b.kind !== 'image'))
})

test('makeVideo: карта глубины рядом с картинкой подхватывается и копируется к звуку', async () => {
  const lessonFile = fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url))
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-art-depth-'))
  const dir = join(workRoot, 'fixtures', 'demo-lesson')
  await mkdir(join(dir, 'art'), { recursive: true })
  await writeFile(join(dir, 'art.json'), JSON.stringify({ version: 1, lessonId: id, scenes: { '1': { kind: 'image', file: 'one.png', placement: 'background' } } }))
  await writeFile(join(dir, 'art', 'one.png'), 'png')
  await writeFile(join(dir, 'art', 'one.depth.png'), 'depth')
  const run: RunCommand = async () => {}
  await makeVideo({ lessonFile, language: 'ru', provider: silenceProvider(), videoProfile: youtube, reelProfile: reels, reel: 1, workRoot }, run)
  const props: FilmProps = JSON.parse(await readFile(join(dir, 'film', 'youtube-16x9.json'), 'utf8'))
  assert.deepEqual(props.scenes[0].backdrop, { file: 'art/one.png', depth: 'art/one.depth.png' })
  assert.equal(await readFile(join(dir, 'voice', 'silence', 'art', 'one.depth.png'), 'utf8'), 'depth')
})
