// Проверка перед публикацией. Правила — на числах, без файлов; целиком — на маленьком mp4, который ffmpeg
// собирает на лету: фон как у кадра, «текст» прямоугольником, голос тоном, немая сцена — приглушённым куском.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { AudioFacts, FilmProps, LessonManifest, MediaFacts, PlatformProfile, VoiceTrack } from '../src/contract.ts'
import { checkLesson, parseLedger } from '../src/check/check.ts'
import { findPersonal } from '../src/check/personal.ts'
import {
  checkAiLabel,
  checkAudio,
  checkCaptions,
  checkFormat,
  checkPlaceholder,
  checkSafeZone,
  checkSchedule,
  checkTempo,
  checkTemplate,
  sceneSpans,
  titleSimilarity,
} from '../src/check/rules.ts'
import { planFilm } from '../src/film/plan.ts'
import { voiceLines } from '../src/voice/lines.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson
const cliFile = fileURLToPath(new URL('../src/cli/check.ts', import.meta.url))

// Маленький профиль: файл для теста собирается за доли секунды, а правила те же, что у настоящих.
const tiny: PlatformProfile = {
  id: 'tiny-16x9',
  title: 'для тестов',
  width: 320,
  height: 180,
  fps: 10,
  maxSeconds: null,
  safe: { top: 20, right: 30, bottom: 20, left: 30 },
  pauseSeconds: 0.4,
  captionWords: 12,
  note: '',
}
const props: FilmProps = planFilm({ manifest, voice, profile: tiny, reel: null })
const seconds = props.scenes.reduce((s, x) => s + x.durationInFrames, 0) / tiny.fps
const media: MediaFacts = { width: 320, height: 180, fps: 10, seconds, videoCodec: 'h264', pixelFormat: 'yuv420p', audioCodec: 'aac', tags: {} }
const loud: AudioFacts = { lufs: -14.2, truePeak: -2, silences: [] }
const verdicts = (findings: { check: string; verdict: string }[]) => findings.map((f) => `${f.check}:${f.verdict}`)

test('формат: размер не как в профиле — стоп; длина не как в плане — стоп', () => {
  assert.deepEqual(verdicts(checkFormat(media, props)), ['формат:ok', 'длина:ok'])
  assert.deepEqual(verdicts(checkFormat({ ...media, width: 640 }, props)), ['формат:fail', 'длина:ok'])
  assert.deepEqual(verdicts(checkFormat({ ...media, seconds: seconds - 3 }, props)), ['формат:ok', 'длина:fail'])
  const short = { ...props, profile: { ...tiny, maxSeconds: 60 } }
  assert.match(checkFormat(media, short)[1]!.detail, /больше предела/)
})

test('звук: немая сцена названа номером, все немые — «нет голоса», громкость по коридору', () => {
  assert.deepEqual(verdicts(checkAudio(media, loud, props)), ['тишина:ok', 'громкость:ok'])
  const [, two] = sceneSpans(props)
  const muted = checkAudio(media, { ...loud, silences: [{ start: two!.start, end: two!.end }] }, props)
  assert.equal(muted[0]!.verdict, 'fail')
  assert.match(muted[0]!.detail, /немые сцены: 2$/)
  const all = checkAudio(media, { lufs: -70, truePeak: null, silences: [{ start: 0, end: seconds }] }, props)
  assert.deepEqual(verdicts(all), ['тишина:fail', 'громкость:fail'])
  assert.deepEqual(verdicts(checkAudio(media, { ...loud, lufs: -18, truePeak: -0.2 }, props)), ['тишина:ok', 'громкость:warn', 'пик:warn'])
  assert.deepEqual(verdicts(checkAudio({ ...media, audioCodec: null }, null, props)), ['звук:fail'])
})

test('темп: по субтитрам и длине речи; тишина «слова / 2,2 с» — 132 слова в минуту', () => {
  assert.deepEqual(verdicts(checkTempo(props)), ['темп:ok'])
  assert.match(checkTempo(props)[0]!.detail, /^слов в минуту — 13\d$/)
  // Та же речь вдвое медленнее: каждая сцена и весь ролик вне 100–140.
  const slow = { ...props, scenes: props.scenes.map((s) => ({ ...s, captions: s.captions.map((c) => ({ ...c, from: c.from * 2, to: c.to * 2 })) })) }
  assert.deepEqual(verdicts(checkTempo(slow)), ['темп:fail', 'темп сцен:warn'])
})

test('субтитры: совпадают с репликой слово в слово; пропуск и чужой текст — стоп', () => {
  const lines = new Map(voiceLines(manifest).map((l) => [l.id, l.text]))
  assert.deepEqual(verdicts(checkCaptions(props, lines)), ['субтитры:ok'])
  const empty = { ...props, scenes: props.scenes.map((s, i) => (i === 1 ? { ...s, captions: [] } : s)) }
  assert.match(checkCaptions(empty, lines)[0]!.detail, /сцена 2: субтитров нет/)
  const wrong = new Map(lines).set('scene-03', 'совсем другой текст')
  assert.match(checkCaptions(props, wrong)[0]!.detail, /сцена 3: субтитры расходятся/)
})

test('заглушка: пустой кадр при описании — стоп; только ключевые слова — посмотреть; схема или кирпич — можно', () => {
  const scene = props.scenes[0]!
  const withScenes = (s: typeof scene) => ({ ...props, scenes: [s] })
  const empty = checkPlaceholder(withScenes({ ...scene, art: [], code: [] }))
  assert.equal(empty[0]!.verdict, 'fail')
  assert.match(empty[0]!.detail, new RegExp(`сцены ${scene.number}$`))
  assert.equal(checkPlaceholder(withScenes({ ...scene, art: [{ kind: 'terms', terms: ['uv'] }] }))[0]!.verdict, 'warn')
  assert.equal(checkPlaceholder(withScenes({ ...scene, art: [{ kind: 'flow', nodes: [{ text: 'a' }, { text: 'b' }] }] }))[0]!.verdict, 'ok')
  const brick = { lang: 'кирпич счётчик', text: 'отправлено на карту: 20\nкартинок: 20' }
  assert.equal(checkPlaceholder(withScenes({ ...scene, art: [], code: [brick] }))[0]!.verdict, 'ok')
  // Кирпич рисуется вместо кадра: слова, выведенные из описания той же сцены, в кадр не попадают — не предупреждать.
  assert.equal(checkPlaceholder(withScenes({ ...scene, art: [{ kind: 'terms', terms: ['kill -9'] }], code: [brick] }))[0]!.verdict, 'ok')
  assert.equal(checkPlaceholder(withScenes({ ...scene, illustration: '', art: [], code: [] }))[0]!.verdict, 'ok')
})

test('безопасная зона: пятно больше порога в поле — стоп с местом и стороной', () => {
  const clean = { scene: 1, second: 2, stray: { top: 0, right: 3, bottom: 0, left: 0 } }
  assert.deepEqual(verdicts(checkSafeZone([clean])), ['безопасная зона:ok'])
  const bad = checkSafeZone([clean, { scene: 2, second: 30.5, stray: { top: 0, right: 900, bottom: 0, left: 0 } }])
  assert.equal(bad[0]!.verdict, 'fail')
  assert.match(bad[0]!.detail, /сцена 2 \(30\.5 с\): справа/)
})

test('личное: почта, домашняя папка, ключ и слово из списка — стоп; example.com и кусок слова — нет', () => {
  const texts = [
    { where: 'описание', text: 'Пиши на mail@example.com, код в /home/user/project' },
    { where: 'сцена 1, код', text: 'channel = open()' },
  ]
  assert.deepEqual(verdicts(findPersonal(texts, ['ann'])), ['личное:ok'])
  const leak = findPersonal(
    [
      { where: 'сцена 2, код', text: 'cd /home/somebody/sepia && export KEY=sk-abcdefghijklmnopqrstuvwxyz' },
      { where: 'описание', text: 'Автор: Ann, a.person@mail.kz, сервер 100.101.5.7' },
    ],
    ['Ann'],
  )
  assert.equal(leak[0]!.verdict, 'fail')
  for (const kind of ['домашняя папка', 'ключ', 'почта', 'адрес внутренней сети', 'слово из личного списка']) assert.match(leak[0]!.detail, new RegExp(kind))
  // Сама находка в отчёт целиком не попадает: отчёт тоже могут переслать.
  assert.doesNotMatch(leak[0]!.detail, /a\.person@mail\.kz|abcdefghij/)
})

test('пометка ИИ: живой голос — «Нет», тишина и синтез — стоп', () => {
  assert.deepEqual(verdicts(checkAiLabel('recording')), ['пометка ИИ:ok'])
  assert.deepEqual(verdicts(checkAiLabel('silence')), ['пометка ИИ:fail'])
  assert.deepEqual(verdicts(checkAiLabel('qwen3-tts')), ['пометка ИИ:fail'])
})

test('история: одна публикация в день, длинный раз в неделю, название не похоже на прошлые', () => {
  const ledger = parseLedger(
    'date,platform,kind,lesson,title,url\n' +
      '2026-12-14,youtube,video,roadmap-python/mission,"Python после Node, зачем он",https://youtu.be/x\n' +
      '2026-12-19,youtube,reel,,Пакет поставил а Python его не видит,\n',
  )
  assert.deepEqual(ledger[0], { date: '2026-12-14', kind: 'video', lesson: 'roadmap-python/mission', title: 'Python после Node, зачем он' })
  assert.deepEqual(verdicts(checkSchedule('reel', 'Совсем новое название', '2026-12-20', ledger)), ['темп выкладки:ok', 'название:ok'])
  assert.match(checkSchedule('reel', 'Другое', '2026-12-19', ledger)[0]!.detail, /не больше одной публикации в день/)
  assert.match(checkSchedule('video', 'Другое', '2026-12-18', ledger)[0]!.detail, /длинный не чаще раза в 7 дней/)
  assert.equal(checkSchedule('video', 'Другое', '2026-12-21', ledger)[0]!.verdict, 'ok')
  const same = checkSchedule('reel', 'Пакет поставил, а Python не видит', '2026-12-22', ledger)
  assert.deepEqual(verdicts(same), ['темп выкладки:ok', 'название:fail'])
  assert.ok(titleSimilarity('Пакеты поставил', 'пакет поставлен') === 1, 'окончания не мешают')
  assert.deepEqual(verdicts(checkSchedule('reel', 'x', '2026-12-22', null)), ['история:warn'])
  assert.throws(() => parseLedger('date,kind,title\n19.12.2026,reel,x\n'), /строка 2: дата/)
})

test('шаблон хода: «Зацепка: …» первой и «Итог и задание» последней — предупреждения', () => {
  assert.deepEqual(verdicts(checkTemplate('Зацепка: ошибка, которой не должно быть', 'Итог и задание')), ['шаблон хода:warn', 'шаблон хода:warn'])
  assert.deepEqual(verdicts(checkTemplate('Зацепки в коде', 'Что дальше')), [])
})

/** Ролик по плану `props`: фон кадра, «текст» прямоугольником (по умолчанию внутри зоны), тон, `mute` — немые секунды. */
function film(file: string, options: { box: string; mute?: [number, number] }) {
  const mute = options.mute ? `,volume=enable='between(t,${options.mute[0]},${options.mute[1]})':volume=0` : ''
  const made = spawnSync('ffmpeg', [
    '-y', '-v', 'error',
    '-f', 'lavfi', '-i', `color=c=0x17161b:s=320x180:r=10:d=${seconds}`,
    '-f', 'lavfi', '-i', `sine=frequency=220:sample_rate=48000:duration=${seconds}`,
    '-vf', `drawbox=${options.box}:color=white:t=fill`,
    '-af', `volume=8dB${mute}`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file,
  ])
  assert.equal(made.status, 0, String(made.stderr))
}

async function lessonFolder(box: string, mute?: [number, number]) {
  const dir = await mkdtemp(join(tmpdir(), 'sepia проверка-'))
  for (const sub of ['film', 'out', 'voice/recording']) await mkdir(join(dir, sub), { recursive: true })
  await writeFile(join(dir, 'manifest.json'), JSON.stringify(manifest))
  await writeFile(join(dir, 'voice/recording/voice.json'), JSON.stringify({ ...voice, provider: 'recording' }))
  await writeFile(join(dir, 'film/tiny-16x9.json'), JSON.stringify(props))
  film(join(dir, 'out/tiny-16x9.mp4'), { box, mute })
  return dir
}

const INSIDE = 'x=60:y=40:w=200:h=100'

test('папка урока целиком: настоящий mp4 — звук, громкость, поля кадра, озвучка по папке voice/', async () => {
  const dir = await lessonFolder(INSIDE)
  const [report] = await checkLesson({ dir, date: '2026-12-19', ledger: [], personalWords: ['никтонезнает'], voice: null })
  const byCheck = Object.fromEntries(report!.findings.map((f) => [f.check, f.verdict]))
  assert.equal(report!.kind, 'video')
  assert.deepEqual(
    { формат: byCheck['формат'], тишина: byCheck['тишина'], громкость: byCheck['громкость'], зона: byCheck['безопасная зона'], ии: byCheck['пометка ИИ'], личное: byCheck['личное'] },
    { формат: 'ok', тишина: 'ok', громкость: 'ok', зона: 'ok', ии: 'ok', личное: 'ok' },
  )
  // Раскадровки у заготовки нет: кадр выведен из описания — ключевые слова, посмотреть глазами.
  assert.equal(byCheck['заглушка'], 'warn')
})

test('папка урока: прямоугольник в поле справа и немая сцена 2 — оба стопа с местом', async () => {
  const [, two] = sceneSpans(props)
  const dir = await lessonFolder('x=300:y=40:w=20:h=100', [two!.start, two!.end])
  const [report] = await checkLesson({ dir, date: '2026-12-19', ledger: null, personalWords: [], voice: null })
  const find = (check: string) => report!.findings.find((f) => f.check === check)!
  assert.equal(find('безопасная зона').verdict, 'fail')
  assert.match(find('безопасная зона').detail, /справа/)
  assert.equal(find('тишина').verdict, 'fail')
  assert.match(find('тишина').detail, /немые сцены: 2$/)
})

test('команда: ✘ — код 1 и строка «СТОП»; урок без рендера — находка «не отрендерен»', async () => {
  const dir = await lessonFolder(INSIDE)
  await writeFile(join(dir, 'film/tiny-16x9-reel-1.json'), JSON.stringify(props))
  const run = spawnSync(process.execPath, [cliFile, dir, '--date', '2026-12-19', '--out', dir], { encoding: 'utf8' })
  assert.equal(run.status, 1, run.stderr)
  assert.match(run.stdout, /tiny-16x9-reel-1\.mp4 \(рилс\)\n {2}✘ файл: не отрендерен/)
  assert.match(run.stdout, /! заглушка/)
  assert.match(run.stdout, /\nСТОП: \d+ ✘/)
  const bad = spawnSync(process.execPath, [cliFile, dir, '--date', '19.12.2026'], { encoding: 'utf8' })
  assert.equal(bad.status, 1)
  assert.match(bad.stderr, /^✘ --date/)
})

test('кегль кода: таблица шире рилса — предупреждение с пунктами на телефоне; перенос и короткий код — можно', async () => {
  const { checkCodeSize } = await import('../src/check/rules.ts')
  const reels: PlatformProfile = JSON.parse(await readFile(new URL('../profiles/reels-9x16.json', import.meta.url), 'utf8'))
  const youtube: PlatformProfile = JSON.parse(await readFile(new URL('../profiles/youtube-16x9.json', import.meta.url), 'utf8'))
  const scene = { ...props.scenes[0]!, art: [] }
  const table = { lang: null, text: 'ключ шага      <run_id>:<seq>\nномер задачи   UUID v5 от ключа шага, пишется в базу до POST /prompt\nпосле падения  GET /api/jobs/{номер} → есть: не шлём, ждём' }
  const long = { lang: 'python', text: 'row = conn.execute("SELECT kind, result FROM steps WHERE run_id = %s AND seq = %s", (run_id, seq)).fetchone()' }
  const at = (profile: PlatformProfile, code: { lang: string | null; text: string }[]) => checkCodeSize({ ...props, profile, scenes: [{ ...scene, code }] })
  const small = at(reels, [table])
  assert.equal(small[0]!.verdict, 'warn')
  assert.match(small[0]!.detail, /сцена 1: \d+ px ≈ \d+(,\d)? pt/)
  assert.equal(at(youtube, [table])[0]!.verdict, 'ok')
  const wrapped = at(reels, [long])
  assert.equal(wrapped[0]!.verdict, 'ok')
  assert.match(wrapped[0]!.detail, /перенос: сцена 1/)
  // Кирпич «код» с той же таблицей — то же правило
  assert.equal(at(reels, [{ lang: 'кирпич код text', text: table.text }])[0]!.verdict, 'warn')
  assert.deepEqual(checkCodeSize({ ...props, scenes: [{ ...scene, code: [] }] }).map((f) => f.verdict), ['ok'])
})
