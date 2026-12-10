// Вся цепочка «урок → ролик и рилс»: разбор → озвучка → два плана → два рендера.
// Каждый шаг оставляет свой JSON в папке урока, поэтому любой можно повторить отдельно и посмотреть глазами.
import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { checkLessonArt } from './art/check.ts'
import type { LessonArt, MakeVideo } from './contract.ts'
import { depthFile } from './art/manifest.ts'
import { ART_PUBLIC_DIR, planFilm } from './film/plan.ts'
import { renderFilm } from './film/render.ts'
import { parseVideoBlock } from './parse/block.ts'
import { alignVoice } from './voice/align.ts'
import { checkVoice } from './voice/asr.ts'
import { voiceLesson } from './voice/lesson.ts'
import { voiceLines } from './voice/lines.ts'

const exists = (file: string) => access(file).then(() => true, () => false)

/**
 * Раскадровка урока: явный файл обязан быть, а файл по умолчанию — `<папка урока>/art.json` — нет: без него каждый
 * кадр выводится из описания. Картинки (`image`) проверяются сразу, до озвучки: нет файла — сначала `npm run art`.
 */
export async function readLessonArt(file: string, lessonId: string, required: boolean): Promise<LessonArt | null> {
  if (!required && !(await exists(file))) return null
  const art = checkLessonArt(JSON.parse(await readFile(file, 'utf8')), lessonId)
  for (const [scene, beats] of Object.entries(art.scenes)) {
    for (const beat of [beats].flat()) {
      if (beat.kind === 'image' && !(await exists(join(dirname(file), 'art', beat.file)))) {
        throw new Error(`раскадровка, сцена ${scene}: нет картинки art/${beat.file} — сделайте её: npm run art -- <урок.md> --scene ${scene}`)
      }
      // Карта глубины рядом (`npm run art -- … --depth`) включает параллакс; нет её — картинка просто медленно едет.
      if (beat.kind === 'image' && beat.depth === undefined && (await exists(join(dirname(file), 'art', depthFile(beat.file))))) beat.depth = depthFile(beat.file)
    }
  }
  return art
}

export const makeVideo: MakeVideo = async (request, run) => {
  const { lessonFile, language, provider, videoProfile, reelProfile, reel, workRoot } = request
  const manifest = parseVideoBlock(await readFile(lessonFile, 'utf8'), { path: lessonFile, language })
  const dir = join(workRoot, manifest.id)
  await mkdir(dir, { recursive: true })
  const manifestFile = join(dir, 'manifest.json')
  await writeFile(manifestFile, JSON.stringify(manifest, null, 2) + '\n')

  const artFile = request.artFile ?? join(dir, 'art.json')
  const art = await readLessonArt(artFile, manifest.id, request.artFile !== undefined)

  const audioDir = join(dir, 'voice', provider.name)
  let voice = await voiceLesson(manifest, provider, audioDir)
  // Выравнивание и проверку Python считает всегда по-настоящему: `run` здесь — только рендер (его печатает --print).
  // Выравнивание — до плана: метки слов идут в субтитры. Проверка — после озвучки и только сообщает: флаги на латинице
  // и цифрах часто ошибка Whisper, а не голоса, поэтому решает человек, послушав, а не команда.
  const lines = voiceLines(manifest)
  if (request.align) voice = await alignVoice(lines, voice, audioDir, request.align)
  const asr = request.asr ? await checkVoice(lines, voice, audioDir, request.asr) : null

  // Оба плана — до первого рендера: ошибка в номере рилса или в пределе длины не должна стоить минут рендера ролика.
  const videoProps = planFilm({ manifest, voice, profile: videoProfile, reel: null, art })
  const reelProps = planFilm({ manifest, voice, profile: reelProfile, reel, art })

  // Remotion видит только одну public-папку — папку озвучки. Картинки кладём туда же, в art/, под своими именами.
  for (const beat of Object.values(art?.scenes ?? {}).flat()) {
    if (beat.kind !== 'image') continue
    for (const name of beat.depth === undefined ? [beat.file] : [beat.file, beat.depth]) {
      const target = join(audioDir, ART_PUBLIC_DIR, name)
      await mkdir(dirname(target), { recursive: true })
      await copyFile(join(dirname(artFile), 'art', name), target)
    }
  }

  const videoName = videoProfile.id
  const reelName = `${reelProfile.id}-reel-${reel}`
  const videoFile = join(dir, 'out', `${videoName}.mp4`)
  const reelFile = join(dir, 'out', `${reelName}.mp4`)
  await renderFilm({ props: videoProps, audioDir, propsFile: join(dir, 'film', `${videoName}.json`), outFile: videoFile }, run)
  await renderFilm({ props: reelProps, audioDir, propsFile: join(dir, 'film', `${reelName}.json`), outFile: reelFile }, run)

  return { dir, manifestFile, voiceFile: join(audioDir, 'voice.json'), videoFile, reelFile, asr }
}
