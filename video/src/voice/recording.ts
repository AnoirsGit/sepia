// Живой голос: владелец начитывает реплики сам. Файл реплики называется её id — `scene-02.m4a`, а обрезанная в рилсе
// сцена — `scene-01-reel-1.m4a`: те же имена, что у WAV синтеза, только расширение своё. Расширения — то, что пишут
// телефон и ноутбук. ffmpeg приводит любой из них к WAV, который ждёт рендер, и длина берётся из готового файла.
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { RecordingProvider, RunCommand, VoiceClip, VoiceLine } from '../contract.ts'
import { spawnRun } from '../run.ts'
import { wavSeconds } from './wav.ts'

export const RECORDING_FORMATS = ['.wav', '.m4a', '.mp3']

/** «сцена 2» или «сцена 1 до слов рилса 1» — по id реплики, как владелец ищет её в списке `--script`. */
export function lineTitle(id: string): string {
  const match = /^scene-(\d+)(?:-reel-(\d+))?$/.exec(id)
  if (!match) return id
  return match[2] === undefined ? `сцена ${Number(match[1])}` : `сцена ${Number(match[1])} до слов рилса ${match[2]}`
}

export const recordingProvider: RecordingProvider = (dir, run = spawnRun) => ({
  name: 'recording',
  settings: {}, // в кэш запись не идёт: см. `whole` в lesson.ts
  byPhrase: false, // человек читает реплику целиком сам: ни фраз, ни словаря
  async synthesize(lines, outDir) {
    // Сначала найти все файлы и только потом конвертировать: неполные записи — ошибка до первой минуты работы,
    // и в ней сразу весь список, а не по одной недостающей сцене за запуск.
    const names = await listOrEmpty(dir)
    const missing: string[] = []
    const found = new Map<string, string>()
    for (const line of lines) {
      const files = RECORDING_FORMATS.map((ext) => line.id + ext).filter((name) => names.includes(name))
      if (files.length > 1) throw new Error(`${lineTitle(line.id)}: записей несколько (${files.join(', ')}), оставьте одну`)
      if (files.length === 0) missing.push(`${lineTitle(line.id)} (${line.id}${RECORDING_FORMATS.join(', ').replace(/, (?=[^,]*$)/, ' или ')})`)
      else found.set(line.id, files[0]!)
    }
    if (missing.length > 0) {
      throw new Error(`нет записей в ${dir}: ${missing.join('; ')}. Что и в какой файл читать — npm run video -- <урок.md> --script`)
    }

    const clips: VoiceClip[] = []
    for (const line of lines) clips.push(await convert(line, join(dir, found.get(line.id)!), outDir, run))
    return clips
  },
})

async function convert(line: VoiceLine, source: string, outDir: string, run: RunCommand): Promise<VoiceClip> {
  const file = `${line.id}.wav`
  // Формат синтеза: 24 кГц, моно, 16 бит. bitexact — без строки с версией ffmpeg в файле.
  const args = ['-y', '-v', 'error', '-i', source, '-vn', '-ar', '24000', '-ac', '1', '-c:a', 'pcm_s16le']
  args.push('-fflags', '+bitexact', '-flags:a', '+bitexact', join(outDir, file))
  try {
    await run('ffmpeg', args, outDir)
  } catch (error) {
    throw new Error(`${lineTitle(line.id)}: запись ${source} не читается (${error instanceof Error ? error.message : String(error)})`)
  }
  return { id: line.id, file, seconds: await wavSeconds(join(outDir, file)) }
}

/** Папки записей ещё нет — значит, не записано ничего: это тот же список недостающих, а не отдельная ошибка. */
async function listOrEmpty(dir: string): Promise<string[]> {
  try {
    return await readdir(dir)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}
