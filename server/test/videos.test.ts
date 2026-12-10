// Экран «Ролики»: список собранных mp4 видеолинии, отдача с перемоткой и проверка перед публикацией.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildApp } from '../src/app.ts'
import { loadConfig } from '../src/config.ts'
import { loadPipelines } from '../src/pipelines.ts'
import type { VideoRunCheck } from '../src/videos.ts'
import type { VideoCheck, VideoFilm } from '../../shared/types.ts'
import { repoPipelines } from './helpers.ts'

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true } catch { return false } })()

/** Папка данных с одним уроком: ролик 16:9 с двумя главами и рилс 9:16 — как их кладёт `npm run video`. */
async function lessonData() {
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-videos-'))
  const lesson = join(dataDir, 'video', 'kurs', 'urok')
  await mkdir(join(lesson, 'out'), { recursive: true })
  await mkdir(join(lesson, 'film'), { recursive: true })
  const meta = join(dataDir, 'chapters.txt')
  await writeFile(meta, ';FFMETADATA1\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=0\nEND=1000\ntitle=01. Начало\n[CHAPTER]\nTIMEBASE=1/1000\nSTART=1000\nEND=2000\ntitle=02. Конец\n')
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=64x36:rate=10:duration=2', '-i', meta, '-map_metadata', '1', '-map_chapters', '1', '-pix_fmt', 'yuv420p', join(lesson, 'out', 'youtube-16x9.mp4')])
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=36x64:rate=10:duration=1', '-pix_fmt', 'yuv420p', join(lesson, 'out', 'reels-9x16-reel-1.mp4')])
  await writeFile(join(lesson, 'film', 'youtube-16x9.json'), JSON.stringify({ title: 'Воркер упал посреди работы', profile: { id: 'youtube-16x9' } }))
  return { dataDir, lesson }
}

async function appWith(dataDir: string, runVideoCheck?: VideoRunCheck) {
  const config = loadConfig({ SEPIA_ROOTS: join(dataDir, 'нет-roots.json'), DATA_DIR: dataDir, PIPELINES_DIR: repoPipelines, COMFY_URL: 'http://127.0.0.1:9', WEB_DIST: join(dataDir, 'web-dist'), MODELS_ROOT: join(dataDir, 'models') })
  return buildApp({ config, catalog: await loadPipelines(config.pipelinesDir), pool: null, runVideoCheck })
}

test('ролики: список из out/ с уроком, видом, длиной и главами из файла', { skip: !hasFfmpeg }, async () => {
  const { dataDir } = await lessonData()
  const app = await appWith(dataDir)
  const res = await app.inject({ method: 'GET', url: '/api/videos' })
  assert.equal(res.statusCode, 200)
  const list = res.json() as VideoFilm[]
  const film = list.find((f) => f.name === 'youtube-16x9')!
  assert.equal(film.id, 'kurs/urok/youtube-16x9')
  assert.equal(film.lesson, 'kurs/urok')
  assert.equal(film.title, 'Воркер упал посреди работы')
  assert.equal(film.format, 'video')
  assert.ok(Math.abs(film.seconds! - 2) < 0.2)
  assert.deepEqual(film.chapters.map((c) => [c.title, Math.round(c.start), Math.round(c.end)]), [['01. Начало', 0, 1], ['02. Конец', 1, 2]])
  const reel = list.find((f) => f.name === 'reels-9x16-reel-1')!
  assert.equal(reel.format, 'reel')
  assert.equal(reel.title, null) // плана нет — названия не выдумываем
  assert.deepEqual(reel.chapters, [])
  // В ответе нет абсолютных путей: наружу только id.
  assert.ok(!res.body.includes(dataDir))
})

test('ролики: пустая папка — пустой список, а не ошибка', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'sepia-videos-'))
  const res = await (await appWith(dataDir)).inject({ method: 'GET', url: '/api/videos' })
  assert.equal(res.statusCode, 200)
  assert.deepEqual(res.json(), [])
})

test('ролики: файл отдаётся с Range — браузер может перематывать', { skip: !hasFfmpeg }, async () => {
  const { dataDir } = await lessonData()
  const app = await appWith(dataDir)
  const url = '/api/videos/file?id=' + encodeURIComponent('kurs/urok/youtube-16x9')
  const whole = await app.inject({ method: 'GET', url })
  assert.equal(whole.statusCode, 200)
  assert.equal(whole.headers['content-type'], 'video/mp4')
  assert.equal(whole.headers['accept-ranges'], 'bytes')
  const part = await app.inject({ method: 'GET', url, headers: { range: 'bytes=0-9' } })
  assert.equal(part.statusCode, 206)
  assert.equal(part.rawPayload.length, 10)
  assert.match(String(part.headers['content-range']), /^bytes 0-9\/\d+$/)
})

test('ролики: путь не из списка не отдаётся — ни ../, ни абсолютный, ни чужой файл', { skip: !hasFfmpeg }, async () => {
  const { dataDir } = await lessonData()
  await writeFile(join(dataDir, 'secret.mp4'), 'x')
  const app = await appWith(dataDir)
  for (const id of ['../secret', 'kurs/urok/../../../secret', '/etc/hostname', 'kurs/urok/youtube-16x9.mp4', 'kurs/urok/manifest', '']) {
    const res = await app.inject({ method: 'GET', url: '/api/videos/file?id=' + encodeURIComponent(id) })
    assert.equal(res.statusCode, 404, id)
    const check = await app.inject({ method: 'GET', url: '/api/videos/check?id=' + encodeURIComponent(id) })
    assert.equal(check.statusCode, 404, id)
  }
})

test('проверка: худшая находка — итог, повтор без изменений берёт тот же итог', { skip: !hasFfmpeg }, async () => {
  const { dataDir, lesson } = await lessonData()
  const calls: string[] = []
  const app = await appWith(dataDir, async (dir) => {
    calls.push(dir)
    return [
      { name: 'youtube-16x9', findings: [{ check: 'формат', verdict: 'ok', detail: '1920×1080' }, { check: 'звук', verdict: 'warn', detail: 'тихо: −22 LUFS' }] },
      { name: 'reels-9x16-reel-1', findings: [{ check: 'длина', verdict: 'fail', detail: 'длиннее 90 с' }] },
    ]
  })
  const get = async (id: string) => (await app.inject({ method: 'GET', url: '/api/videos/check?id=' + encodeURIComponent(id) })).json() as VideoCheck
  const film = await get('kurs/urok/youtube-16x9')
  assert.equal(film.verdict, 'warn')
  assert.equal(film.error, null)
  assert.deepEqual(film.findings.map((f) => f.check), ['формат', 'звук'])
  assert.equal((await get('kurs/urok/reels-9x16-reel-1')).verdict, 'fail')
  // Один прогон проверки на урок: второй ролик того же урока и повтор берут готовый итог.
  await get('kurs/urok/youtube-16x9')
  assert.deepEqual(calls, [lesson])
})

test('проверка: урок без плана — понятное объяснение, а не 500', { skip: !hasFfmpeg }, async () => {
  const { dataDir } = await lessonData()
  // Настоящая проверка видеолинии: в папке нет manifest.json — она падает, экран должен сказать почему.
  const app = await appWith(dataDir)
  const res = await app.inject({ method: 'GET', url: '/api/videos/check?id=' + encodeURIComponent('kurs/urok/youtube-16x9') })
  assert.equal(res.statusCode, 200)
  const check = res.json() as VideoCheck
  assert.equal(check.verdict, null)
  assert.match(check.error!, /manifest\.json/)
  assert.ok(!check.error!.includes(dataDir), 'абсолютный путь наружу не идёт')
})
