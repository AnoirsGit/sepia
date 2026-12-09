// Запуск рендера без браузера: подставной `run` записывает, что было бы запущено.
import assert from 'node:assert/strict'
import { mkdtemp, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { LessonManifest, PlatformProfile, VoiceTrack } from '../src/contract.ts'
import { planFilm } from '../src/film/plan.ts'
import { renderFilm } from '../src/film/render.ts'
import manifestJson from './fixtures/demo-lesson.manifest.json' with { type: 'json' }
import voiceJson from './fixtures/demo-lesson.voice.json' with { type: 'json' }
import youtubeJson from '../profiles/youtube-16x9.json' with { type: 'json' }

const manifest: LessonManifest = manifestJson
const voice: VoiceTrack = voiceJson
const youtube: PlatformProfile = youtubeJson
const videoDir = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '')

const job = async () => {
  const root = await mkdtemp(join(tmpdir(), 'sepia-render-'))
  return {
    props: planFilm({ manifest, voice, profile: youtube, reel: null }),
    audioDir: join(root, 'voice', 'silence'),
    // Папок film/ и out/ ещё нет: renderFilm обязан создать их сам.
    propsFile: join(root, 'film', 'youtube-16x9.json'),
    outFile: join(root, 'out', 'youtube-16x9.mp4'),
  }
}

test('renderFilm пишет свойства файлом и зовёт remotion render один раз из папки video', async () => {
  const j = await job()
  const calls: { command: string; args: string[]; cwd: string }[] = []
  await renderFilm(j, async (command, args, cwd) => {
    calls.push({ command, args, cwd })
  })
  assert.deepEqual(JSON.parse(await readFile(j.propsFile, 'utf8')), j.props)
  assert.deepEqual(calls, [
    {
      command: 'npx',
      args: ['--no-install', 'remotion', 'render', 'src/remotion/index.ts', 'Film', j.outFile, '--props=' + j.propsFile, '--public-dir=' + j.audioDir],
      cwd: videoDir,
    },
  ])
})

test('отказ запуска доходит наружу', async () => {
  const j = await job()
  await assert.rejects(
    renderFilm(j, async () => {
      throw new Error('remotion упал')
    }),
    /remotion упал/,
  )
})
