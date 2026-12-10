// Команда `npm run video -- <урок.md>` из корня репозитория: ролик 16:9 и один рилс 9:16 из урока.
// Параметры и их значения по умолчанию — таблица команд в docs/video-pipeline.md.
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { AsrLine, EspeechOptions, PlatformProfile, QwenOptions, RunCommand, SpeechTools, VoiceProvider } from '../contract.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { makeVideo } from '../make.ts'
import { lessonId, parseVideoBlock } from '../parse/block.ts'
import { voiceLines } from '../voice/lines.ts'
import { espeechProvider } from '../voice/espeech.ts'
import { qwenProvider } from '../voice/qwen.ts'
import { lineTitle, recordingProvider, RECORDING_FORMATS } from '../voice/recording.ts'
import { silenceProvider } from '../voice/silence.ts'

const USAGE =
  'npm run video -- <урок.md> [--reel 1] [--lang ru] [--voice silence|qwen|espeech|recording] [--qwen <настройки.json>] ' +
  '[--espeech <настройки.json>] [--asr] [--align] [--record <папка записей>] [--video-profile youtube-16x9] [--reel-profile reels-9x16] [--out data/video] [--art <раскадровка.json>] [--print] [--script]'

// `npm run -w video` переходит в папку video/, а пути человек писал от той папки, где запустил npm.
export const base = process.env.INIT_CWD ?? process.cwd()

export async function readProfile(id: string): Promise<PlatformProfile> {
  const dir = join(VIDEO_DIR, 'profiles')
  const known = (await readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length))
  // Сверка со списком, а не просто чтение файла: имя из командной строки не должно уводить путь за пределы папки.
  if (!known.includes(id)) throw new Error(`профиля «${id}» нет; есть: ${known.sort().join(', ')}`)
  return JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8'))
}

/**
 * Настройки ESpeech из файла в `data/` (в нём путь к образцу голоса — вне репозитория). Python можно не писать в файл,
 * а дать переменной SEPIA_ESPEECH_PYTHON: окружение с моделью живёт снаружи, у каждой машины своё.
 */
const ESPEECH_DEFAULTS = { nfe: 64, cfg: 2.5, speed: 0.92, seed: 42, post: 'clarity' } as const

async function readEspeech(file: string | undefined): Promise<EspeechOptions> {
  if (file === undefined) throw new Error('для --voice espeech нужен файл настроек: --espeech <настройки.json>')
  const options = { ...ESPEECH_DEFAULTS, python: process.env.SEPIA_ESPEECH_PYTHON, ...JSON.parse(await readFile(resolve(base, file), 'utf8')) }
  if (!options.python) throw new Error('espeech: нет Python — поле «python» в настройках или переменная SEPIA_ESPEECH_PYTHON')
  return options
}

/** Python проверки и выравнивания — только из переменной: это чужое окружение, путь у каждой машины свой. */
export function speechTools(): SpeechTools {
  const python = process.env.SEPIA_SPEECH_PYTHON
  if (!python) throw new Error('для --asr и --align нужна переменная SEPIA_SPEECH_PYTHON: Python с faster-whisper и ctc-forced-aligner')
  return { python, device: process.env.SEPIA_SPEECH_DEVICE ?? 'cpu' }
}

function printAsr(lines: AsrLine[]) {
  for (const l of lines) console.log(`${l.flag ? '!!' : 'ok'} ${l.id} cer=${l.cer} пропуск=${l.missingRun} | ${l.heard}`)
  const bad = lines.filter((l) => l.flag).length
  console.log(`проверка распознаванием: с флагом ${bad} из ${lines.length}${bad ? ' — послушать; латиница и цифры часто ошибка Whisper' : ''}`)
}

export async function readProvider(voice: string, qwenFile: string | undefined, espeechFile: string | undefined, recordDir: string): Promise<VoiceProvider> {
  if (voice === 'silence') return silenceProvider()
  if (voice === 'recording') return recordingProvider(recordDir)
  if (voice === 'espeech') return espeechProvider(await readEspeech(espeechFile))
  if (voice !== 'qwen') throw new Error(`озвучки «${voice}» нет; есть: silence, qwen, espeech, recording`)
  if (qwenFile === undefined) throw new Error('для --voice qwen нужен файл настроек: --qwen <настройки.json>')
  const options: QwenOptions = JSON.parse(await readFile(resolve(base, qwenFile), 'utf8'))
  return qwenProvider(options)
}

/**
 * --script: что читать и в какой файл — для записи голоса с экрана. Только печать, файлов не пишет. Текст — как у
 * синтеза: без обратных кавычек; реплики те же, что ждёт озвучка, включая обрезанные сцены всех рилсов.
 */
async function printScript(lessonFile: string, language: string, recordDir: string) {
  const manifest = parseVideoBlock(await readFile(lessonFile, 'utf8'), { path: lessonFile, language })
  console.log(`Папка записей: ${recordDir}`)
  console.log(`Форматы: ${RECORDING_FORMATS.join(', ')} — по одному файлу на реплику.\n`)
  for (const line of voiceLines(manifest)) console.log(`${line.id}.wav — ${lineTitle(line.id)}\n${line.text}\n`)
}

// --print: всё готовится по-настоящему, но рендер не запускается — команда печатается так, чтобы её можно было
// скопировать в терминал (путь с пробелом — в одинарных кавычках).
const quote = (arg: string) => (/^[\w./=:@+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`)
const printRun: RunCommand = async (command, args, cwd) => {
  console.log(`cd ${quote(cwd)} && ${[command, ...args].map(quote).join(' ')}`)
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string', default: 'ru' },
      voice: { type: 'string', default: 'silence' },
      qwen: { type: 'string' },
      espeech: { type: 'string' },
      asr: { type: 'boolean', default: false },
      align: { type: 'boolean', default: false },
      reel: { type: 'string', default: '1' },
      'video-profile': { type: 'string', default: 'youtube-16x9' },
      'reel-profile': { type: 'string', default: 'reels-9x16' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      print: { type: 'boolean', default: false },
      record: { type: 'string' },
      script: { type: 'boolean', default: false },
      art: { type: 'string' },
    },
  })
  if (positionals.length !== 1) throw new Error(`нужен ровно один урок: ${USAGE}`)
  const reel = Number(values.reel)
  if (!Number.isInteger(reel) || reel < 1) throw new Error(`--reel — номер рилса с единицы, а не «${values.reel}»`)

  const lessonFile = resolve(base, positionals[0]!)
  const workRoot = resolve(base, values.out)
  // Записи — в папке урока рядом с результатами: `data/video/<урок>/record/`, если не сказано иначе.
  const recordDir = values.record === undefined ? join(workRoot, lessonId(lessonFile), 'record') : resolve(base, values.record)
  if (values.script) return printScript(lessonFile, values.lang, recordDir)

  const result = await makeVideo(
    {
      lessonFile,
      language: values.lang,
      provider: await readProvider(values.voice, values.qwen, values.espeech, recordDir),
      videoProfile: await readProfile(values['video-profile']),
      reelProfile: await readProfile(values['reel-profile']),
      reel,
      workRoot,
      asr: values.asr ? speechTools() : undefined,
      align: values.align ? speechTools() : undefined,
      ...(values.art === undefined ? {} : { artFile: resolve(base, values.art) }),
    },
    values.print ? printRun : undefined,
  )
  if (result.asr) printAsr(result.asr)
  console.log(`папка урока: ${result.dir}`)
  if (!values.print) console.log(`ролик: ${result.videoFile}\nрилс: ${result.reelFile}`)
}

// import.meta.main: файл запущен командой, а не импортирован — сборка курса (cli/course.ts) берёт отсюда разбор
// озвучки и профилей и не должна при этом запускать сборку одного урока.
if (import.meta.main) {
  try {
    await main()
  } catch (error) {
    // Человеку — одна строка с причиной, без стека: все наши ошибки уже называют место и что чинить.
    console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
    process.exit(1)
  }
}
