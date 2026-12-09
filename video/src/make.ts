// Вся цепочка «урок → ролик и рилс»: разбор → озвучка → два плана → два рендера.
// Каждый шаг оставляет свой JSON в папке урока, поэтому любой можно повторить отдельно и посмотреть глазами.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { MakeVideo } from './contract.ts'
import { planFilm } from './film/plan.ts'
import { renderFilm } from './film/render.ts'
import { parseVideoBlock } from './parse/block.ts'
import { alignVoice } from './voice/align.ts'
import { checkVoice } from './voice/asr.ts'
import { voiceLesson } from './voice/lesson.ts'
import { voiceLines } from './voice/lines.ts'

export const makeVideo: MakeVideo = async (request, run) => {
  const { lessonFile, language, provider, videoProfile, reelProfile, reel, workRoot } = request
  const manifest = parseVideoBlock(await readFile(lessonFile, 'utf8'), { path: lessonFile, language })
  const dir = join(workRoot, manifest.id)
  await mkdir(dir, { recursive: true })
  const manifestFile = join(dir, 'manifest.json')
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n')

  const audioDir = join(dir, 'voice', provider.name)
  let voice = await voiceLesson(manifest, provider, audioDir)
  // Выравнивание и проверку Python считает всегда по-настоящему: `run` здесь — только рендер (его печатает --print).
  // Выравнивание — до плана: метки слов идут в субтитры. Проверка — после озвучки и только сообщает: флаги на латинице
  // и цифрах часто ошибка Whisper, а не голоса, поэтому решает человек, послушав, а не команда.
  const lines = voiceLines(manifest)
  if (request.align) voice = await alignVoice(lines, voice, audioDir, request.align)
  const asr = request.asr ? await checkVoice(lines, voice, audioDir, request.asr) : null

  // Оба плана — до первого рендера: ошибка в номере рилса или в пределе длины не должна стоить минут рендера ролика.
  const videoProps = planFilm({ manifest, voice, profile: videoProfile, reel: null })
  const reelProps = planFilm({ manifest, voice, profile: reelProfile, reel })

  const videoName = videoProfile.id
  const reelName = `${reelProfile.id}-reel-${reel}`
  const videoFile = join(dir, 'out', `${videoName}.mp4`)
  const reelFile = join(dir, 'out', `${reelName}.mp4`)
  await renderFilm({ props: videoProps, audioDir, propsFile: join(dir, 'film', `${videoName}.json`), outFile: videoFile }, run)
  await renderFilm({ props: reelProps, audioDir, propsFile: join(dir, 'film', `${reelName}.json`), outFile: reelFile }, run)

  return { dir, manifestFile, voiceFile: join(audioDir, 'voice.json'), videoFile, reelFile, asr }
}
