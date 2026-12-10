// План фильма — чистый расчёт: манифест + озвучка + профиль → свойства композиции. Браузер не нужен.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { FilmProps, LessonManifest, PlatformProfile, VoiceTrack } from '../src/contract.ts'
import { splitCaptions } from '../src/film/captions.ts'
import { filmFrames, planFilm } from '../src/film/plan.ts'
import { highlightedLines } from '../src/remotion/highlight.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson
const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson

const video = () => planFilm({ manifest, voice, profile: youtube, reel: null })
const reel1 = () => planFilm({ manifest, voice, profile: reels, reel: 1 })

test('ролик: три сцены, длины в кадрах, название, звук', () => {
  const props = video()
  assert.deepEqual(props.scenes.map((s) => s.number), [1, 2, 3])
  assert.deepEqual(props.scenes.map((s) => s.durationInFrames), [722, 885, 899])
  assert.equal(filmFrames(props), 2506 + 66) // + титул урока 2,2 с
  assert.equal(props.title, 'Почему 0.1 + 0.2 не равно 0.3')
  assert.equal(props.overlay, null)
  assert.deepEqual(props.scenes.map((s) => s.audio), ['scene-01.wav', 'scene-02.wav', 'scene-03.wav'])
  assert.equal(props.scenes[1].code.length, 2)
  // Все подписи кадра — из LABELS по языку, а не строками в компоненте. Подписи «Иллюстрация — черновик» больше нет.
  assert.deepEqual(Object.keys(props.labels).sort(), ['output', 'quiz', 'scene', 'summary'])
  // У каждой сцены есть кадр на месте иллюстрации, выведенный из описания.
  for (const scene of props.scenes) assert.ok(scene.art.length > 0, `сцена ${scene.number} без кадра`)
  assert.equal(props.lessonId, 'fixtures/demo-lesson')
  assert.equal(props.language, 'ru')
  assert.deepEqual(props.profile, youtube)
})

test('рилс 1: сцена 1 обрезана своей репликой, затем сцена 2 целиком', () => {
  const props = reel1()
  assert.deepEqual(props.scenes.map((s) => s.number), [1, 2])
  assert.deepEqual(props.scenes.map((s) => s.durationInFrames), [473, 882])
  assert.equal(filmFrames(props), 1355)
  assert.deepEqual(props.scenes.map((s) => s.audio), ['scene-01-reel-1.wav', 'scene-02.wav'])
  assert.equal(props.title, 'Python считает, что 0.1 + 0.2 — это не 0.3')
  assert.equal(props.overlay, manifest.reels[0].caption)
  const first = props.scenes[0].captions
  assert.ok(!first.some((c) => c.text.includes('И сразу вопрос')))
  assert.equal(first.at(-1)?.text, 'компьютер хранит дроби.')
})

test('субтитры каждой сцены покрывают звук без дыр и складываются в текст куска', () => {
  const cases = [
    { props: video(), narrations: manifest.scenes.map((s) => s.narration), lines: ['scene-01', 'scene-02', 'scene-03'] },
    { props: reel1(), narrations: manifest.reels[0].parts.map((p) => p.narration), lines: ['scene-01-reel-1', 'scene-02'] },
  ]
  for (const { props, narrations, lines } of cases) {
    props.scenes.forEach((scene, i) => {
      const clip = voice.clips.find((c) => c.id === lines[i])!
      const cues = scene.captions
      assert.equal(cues[0].from, 0)
      for (let k = 1; k < cues.length; k++) assert.equal(cues[k].from, cues[k - 1].to)
      assert.equal(cues.at(-1)!.to, Math.ceil(clip.seconds * props.profile.fps))
      for (const cue of cues) {
        assert.ok(!cue.text.includes('`'), cue.text)
        assert.ok(cue.text.split(' ').length <= props.profile.captionWords, cue.text)
      }
      const joined = cues.map((c) => c.text).join(' ')
      assert.equal(joined, narrations[i].replaceAll('`', '').split(/\s+/).join(' '))
    })
  }
  assert.equal(video().scenes[0].captions.at(-1)!.to, 710)
})

test('опорные показы субтитров', () => {
  const v = video().scenes[0].captions
  assert.deepEqual(v[0], { text: 'Сложи в Python одну десятую и две десятых.', from: 0, to: 109 })
  assert.deepEqual(v[1], { text: 'Ждёшь три десятых — а получаешь число с длинным хвостом.', from: 109, to: 246 })
  assert.deepEqual(reel1().scenes[0].captions[0], { text: 'Сложи в Python одну', from: 0, to: 55 })
})

test('splitCaptions: длинное предложение режется подряд, обратные кавычки уходят', () => {
  assert.deepEqual(splitCaptions('Раз `два` три четыре пять. Шесть!', 60, 2), [
    { text: 'Раз два', from: 0, to: 20 },
    { text: 'три четыре', from: 20, to: 40 },
    { text: 'пять.', from: 40, to: 50 },
    { text: 'Шесть!', from: 50, to: 60 },
  ])
})

test('ошибки плана называют причину', () => {
  assert.throws(
    () => planFilm({ manifest, voice: { ...voice, sourceSha256: '0'.repeat(64) }, profile: youtube, reel: null }),
    /озвучка снята с другой версии урока/,
  )
  assert.throws(
    () => planFilm({ manifest, voice: { ...voice, clips: voice.clips.filter((c) => c.id !== 'scene-02') }, profile: youtube, reel: null }),
    /scene-02/,
  )
  assert.throws(() => planFilm({ manifest, voice, profile: reels, reel: 9 }), /рилс 9/)
  assert.throws(() => planFilm({ manifest: { ...manifest, language: 'xx' }, voice, profile: youtube, reel: null }), /xx/)
  // 2506 кадров сцен + 66 титула при 30 к/с — 85,7 с: обе цифры в тексте, чтобы было видно, на сколько не влезли.
  assert.throws(() => planFilm({ manifest, voice, profile: { ...youtube, maxSeconds: 10 }, reel: null }), /85[.,]7.*10|10.*85[.,]7/)
})

test('свойства переживают JSON: рендер получает их файлом', () => {
  for (const props of [video(), reel1()]) {
    const back: FilmProps = JSON.parse(JSON.stringify(props))
    assert.deepEqual(back, props)
  }
})

test('подсветка кода: строки, которые описание иллюстрации называет в обратных кавычках', () => {
  const [scene1, scene2, scene3] = video().scenes
  assert.deepEqual(highlightedLines(scene1.code[0].text, scene1.illustration), [0, 1])
  assert.deepEqual(highlightedLines(scene2.code[0].text, scene2.illustration), [2])
  assert.deepEqual(highlightedLines(scene2.code[1].text, scene2.illustration), [0])
  // Пустые строки и строки, о которых описание молчит, не светятся.
  assert.deepEqual(highlightedLines('a = 1\n\nb = 2', scene3.illustration), [])
})
