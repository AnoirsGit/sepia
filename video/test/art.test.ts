// Кадр на месте иллюстрации: вывод из описания, проверка раскадровки, раскадровка в плане фильма и в сборке.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { checkLessonArt } from '../src/art/check.ts'
import { arrowChain, deriveArt } from '../src/art/derive.ts'
import type { FilmProps, LessonManifest, PlatformProfile, RunCommand, VoiceTrack } from '../src/contract.ts'
import { planFilm } from '../src/film/plan.ts'
import { makeVideo } from '../src/make.ts'
import { silenceProvider } from '../src/voice/silence.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }
import reelsJson from '../profiles/reels-9x16.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson
const youtube: PlatformProfile = youtubeJson
const reels: PlatformProfile = reelsJson
const id = 'fixtures/demo-lesson'

test('стрелки: цепочка из одного предложения, без слова «блок» и хвоста фразы', () => {
  const nodes = (text: string) => arrowChain(text)?.map((n) => n.text)
  assert.deepEqual(nodes('Кадр 3: схема собирается по стрелкам: блок `a.toml` → блок `a.lock` → блок `.venv`; сверху блок `run`.'), ['`a.toml`', '`a.lock`', '`.venv`'])
  assert.deepEqual(nodes('В конце стрелка: «`a.toml` + `a.lock` → `.venv` за секунды».'), ['`a.toml` + `a.lock`', '`.venv` за секунды'])
  assert.deepEqual(nodes('Рядом схема: `x` → `y`, сверху `z`.'), ['`x`', '`y`'])
  assert.equal(arrowChain('Стрелок нет.'), null)
})

test('вывод из описания: карточки, стрелки, термины, пусто', () => {
  assert.deepEqual(deriveArt('Три карточки: «pytest — работает ли код», «ruff — нет ли мусора», «pyright — сходятся ли типы».'), [
    {
      kind: 'cards',
      cards: [
        { text: 'pytest', note: 'работает ли код' },
        { text: 'ruff', note: 'нет ли мусора' },
        { text: 'pyright', note: 'сходятся ли типы' },
      ],
    },
  ])
  // Одна-две подписи при стрелке — подписи к схеме: главное стрелки.
  assert.equal(deriveArt('Подпись «удалена». Схема: `a` → `b`.')[0].kind, 'flow')
  assert.deepEqual(deriveArt('Терминал: `uv run pytest`, вывод `2 passed`, снова `2 passed`.'), [{ kind: 'terms', terms: ['uv run pytest', '2 passed'] }])
  assert.deepEqual(deriveArt('Рисунок: общая кухня, двое тянутся к одной банке.'), [])
  // Ни одна сцена заготовки не остаётся без кадра.
  for (const scene of manifest.scenes) assert.ok(deriveArt(scene.illustration).length > 0)
})

test('раскадровка: короткая запись строкой, биты списком, ошибки с местом', () => {
  const art = checkLessonArt(
    { version: 1, lessonId: id, scenes: { '1': { kind: 'flow', nodes: ['`a`', { text: 'b', tone: 'ok' }] }, '2': [{ kind: 'question', text: 'Да?' }, { kind: 'terms', terms: ['x'] }] } },
    id,
  )
  assert.deepEqual(art.scenes['1'], [{ kind: 'flow', nodes: [{ text: '`a`' }, { text: 'b', tone: 'ok' }] }])
  assert.equal((art.scenes['2'] as unknown[]).length, 2)

  const bad = (scenes: unknown, message: RegExp, lessonId = id) => assert.throws(() => checkLessonArt({ version: 1, lessonId, scenes }, id), message)
  bad({}, /для урока «чужой»/, 'чужой')
  bad({ '1': { kind: 'mermaid' } }, /сцена 1: «kind» — одно из/)
  bad({ '1': [{ kind: 'flow', nodes: ['a', 'b'] }, { kind: 'cards', cards: [] }] }, /сцена 1, бит 2: «cards» — непустой список/)
  bad({ '1': { kind: 'checklist', rows: [{ text: 'a', value: 'да', tone: 'green' }] } }, /rows\[0\]: «tone» — одно из/)
  bad({ '1': { kind: 'image', file: '../secret.png' } }, /внутри папки art/)
  bad({ 'первая': { kind: 'terms', terms: ['a'] } }, /ключ — номер сцены/)
})

test('план фильма: раскадровка главнее описания, картинка — путь в public-папке, чужая сцена — ошибка', () => {
  const art = checkLessonArt({ version: 1, lessonId: id, scenes: { '2': { kind: 'image', file: 'kitchen.png' } } }, id)
  const props = planFilm({ manifest, voice, profile: youtube, reel: null, art })
  assert.deepEqual(props.scenes[1].art, [{ kind: 'image', file: 'art/kitchen.png' }])
  assert.deepEqual(props.scenes[0].art, deriveArt(manifest.scenes[0].illustration))
  // Рилс берёт те же кадры сцен.
  assert.deepEqual(planFilm({ manifest, voice, profile: reels, reel: 1, art }).scenes[1].art, props.scenes[1].art)
  const stray = checkLessonArt({ version: 1, lessonId: id, scenes: { '9': { kind: 'terms', terms: ['a'] } } }, id)
  assert.throws(() => planFilm({ manifest, voice, profile: youtube, reel: null, art: stray }), /сцены 9 в уроке/)
})

test('makeVideo: art.json рядом с результатами подхватывается сам, картинка копируется к звуку, нет картинки — ошибка до озвучки', async () => {
  const lessonFile = fileURLToPath(new URL('./fixtures/demo-lesson.md', import.meta.url))
  const workRoot = await mkdtemp(join(tmpdir(), 'sepia-art-'))
  const dir = join(workRoot, 'fixtures', 'demo-lesson')
  await mkdir(join(dir, 'art'), { recursive: true })
  await writeFile(join(dir, 'art.json'), JSON.stringify({ version: 1, lessonId: id, scenes: { '1': { kind: 'image', file: 'one.png' } } }))
  const run: RunCommand = async () => {}
  const request = { lessonFile, language: 'ru', provider: silenceProvider(), videoProfile: youtube, reelProfile: reels, reel: 1, workRoot }

  await assert.rejects(makeVideo(request, run), /сцена 1: нет картинки art\/one\.png/)
  await writeFile(join(dir, 'art', 'one.png'), 'png')
  const result = await makeVideo(request, run)
  const props: FilmProps = JSON.parse(await readFile(join(dir, 'film', 'youtube-16x9.json'), 'utf8'))
  assert.deepEqual(props.scenes[0].art, [{ kind: 'image', file: 'art/one.png' }])
  assert.equal(await readFile(join(dir, 'voice', 'silence', 'art', 'one.png'), 'utf8'), 'png')
  assert.equal(result.dir, dir)
  // Явный файл обязан быть.
  await assert.rejects(makeVideo({ ...request, artFile: join(workRoot, 'нет.json') }, run), /ENOENT/)
})

test('масштаб бита: с полем от краёв коробки, округление вниз, не больше предела', async () => {
  const { fitScale } = await import('../src/film/fit.ts')
  // Ролик о sepia, сцена 10: ряд «намерение записано → убит → отправки не было» шире коробки 1728 px.
  const k = fitScale(1728, 560, 1203, 250, 20, 1.5)
  assert.ok(1203 * k <= 1728 - 40, `ряд не доходит до краёв: ${1203 * k}`)
  assert.equal(fitScale(1000, 1000, 100, 100, 0, 1.5), 1.5)
  assert.equal(fitScale(1000, 300, 2000, 100, 0, 1.5), 0.5)
})
