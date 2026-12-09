// Общие заготовки должны сходиться между собой: по ним разбор, озвучка и рендер пишутся независимо друг от друга.
// Поправил урок-образец — этот тест скажет, какие ожидаемые файлы и где разошлись.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { test } from 'node:test'
import type { LessonManifest, PlatformProfile, VoiceTrack } from '../src/contract.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }

// Присваивание с типом — проверка на typecheck: заготовка обязана подходить под контракт.
const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson

const lessonUrl = new URL('./fixtures/demo-lesson.md', import.meta.url)
const profilesUrl = new URL('../profiles/', import.meta.url)

// Те же строки, что в проверке формата уроков (atlas, check.py): обёртка блока сверяется посимвольно.
const HEAD = '<!-- private -->\n\n<details>\n<summary>Для видео: текст и структура</summary>\n\n'
const TAIL = '\n\n</details>\n\n<!-- /private -->\n'

const words = (text: string) => text.replaceAll('`', '').split(/\s+/).filter(Boolean).length

test('урок-образец: блок «Для видео» один, в конце файла, в обёртке по шаблону', async () => {
  const text = await readFile(lessonUrl, 'utf8')
  assert.equal(text.split(HEAD).length - 1, 1)
  assert.ok(text.endsWith(TAIL))
  assert.ok(text.indexOf(HEAD) > 0, 'над блоком есть текст урока')
})

test('манифест-образец снят именно с этого файла и связан внутри себя', async () => {
  const text = await readFile(lessonUrl, 'utf8')
  assert.equal(manifest.source.sha256, createHash('sha256').update(text).digest('hex'), 'урок-образец менялся — пересними manifest и voice')
  assert.equal(manifest.id, 'fixtures/demo-lesson')
  assert.deepEqual(manifest.scenes.map((s) => s.number), [1, 2, 3])
  assert.deepEqual(manifest.scenes.map((s) => s.lineId), ['scene-01', 'scene-02', 'scene-03'])
  assert.deepEqual(manifest.scenes.map((s) => s.code.map((c) => c.lang)), [[null], ['python', null], []])
  for (const scene of manifest.scenes) assert.ok(text.includes(`| ${scene.narration} | ${scene.illustration} |`), `сцена ${scene.number}: тексты слово в слово`)
  for (const reel of manifest.reels) {
    for (const part of reel.parts) {
      const scene = manifest.scenes.find((s) => s.number === part.scene)
      assert.ok(scene, `рилс ${reel.number}: сцена ${part.scene} есть`)
      if (part.until === null) {
        assert.equal(part.lineId, scene.lineId)
        assert.equal(part.narration, scene.narration)
      } else {
        assert.equal(part.lineId, `${scene.lineId}-reel-${reel.number}`)
        assert.ok(scene.narration.startsWith(`${part.narration} ${part.until}`), 'обрезанный текст — начало сцены до фразы')
      }
    }
  }
})

test('озвучка-образец: клип на каждую реплику, длина — слова / 2,2', () => {
  assert.equal(voice.lessonId, manifest.id)
  assert.equal(voice.sourceSha256, manifest.source.sha256)
  const lines = [
    ...manifest.scenes.map((s) => ({ id: s.lineId, narration: s.narration })),
    ...manifest.reels.flatMap((r) => r.parts.filter((p) => p.until !== null).map((p) => ({ id: p.lineId, narration: p.narration }))),
  ]
  assert.deepEqual(voice.clips.map((c) => c.id), lines.map((l) => l.id))
  for (const [i, clip] of voice.clips.entries()) {
    assert.equal(clip.file, `${clip.id}.wav`)
    // Тишина пишется с частотой 24 000 Гц, длина округлена до целого отсчёта — отсюда допуск.
    assert.ok(Math.abs(clip.seconds - words(lines[i]!.narration) / 2.2) <= 1 / 24000, `${clip.id}: ${clip.seconds} с`)
  }
})

test('профили площадок: файл назван по id, безопасная зона оставляет место в кадре', async () => {
  const files = (await readdir(profilesUrl)).filter((f) => f.endsWith('.json'))
  assert.deepEqual(files.sort(), ['reels-9x16.json', 'tiktok-9x16.json', 'youtube-16x9.json'])
  for (const file of files) {
    const p: PlatformProfile = JSON.parse(await readFile(new URL(file, profilesUrl), 'utf8'))
    assert.equal(`${p.id}.json`, file)
    for (const n of [p.width, p.height, p.fps, p.captionWords]) assert.ok(Number.isInteger(n) && n > 0, `${file}: целое больше нуля`)
    assert.ok(p.maxSeconds === null || p.maxSeconds > 0)
    assert.ok(p.pauseSeconds >= 0)
    // «Не больше половины», а не «меньше»: у официальной зоны вертикали (288 + 672 из 1920) — ровно половина высоты.
    assert.ok(p.safe.left + p.safe.right <= p.width / 2 && p.safe.top + p.safe.bottom <= p.height / 2, `${file}: зона съела больше половины кадра`)
    assert.ok(p.title.length > 0 && p.note.length > 0)
  }
})
