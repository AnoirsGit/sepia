// Команда `npm run video -- <урок.md>` из корня репозитория: ролик 16:9 и один рилс 9:16 из урока.
// Параметры и их значения по умолчанию — таблица команд в docs/video-pipeline.md.
import { readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { PlatformProfile, QwenOptions, RunCommand, VoiceProvider } from '../contract.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { makeVideo } from '../make.ts'
import { qwenProvider } from '../voice/qwen.ts'
import { silenceProvider } from '../voice/silence.ts'

const USAGE =
  'npm run video -- <урок.md> [--reel 1] [--lang ru] [--voice silence|qwen --qwen <настройки.json>] ' +
  '[--video-profile youtube-16x9] [--reel-profile reels-9x16] [--out data/video] [--print]'

// `npm run -w video` переходит в папку video/, а пути человек писал от той папки, где запустил npm.
const base = process.env.INIT_CWD ?? process.cwd()

async function readProfile(id: string): Promise<PlatformProfile> {
  const dir = join(VIDEO_DIR, 'profiles')
  const known = (await readdir(dir)).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length))
  // Сверка со списком, а не просто чтение файла: имя из командной строки не должно уводить путь за пределы папки.
  if (!known.includes(id)) throw new Error(`профиля «${id}» нет; есть: ${known.sort().join(', ')}`)
  return JSON.parse(await readFile(join(dir, `${id}.json`), 'utf8'))
}

async function readProvider(voice: string, qwenFile: string | undefined): Promise<VoiceProvider> {
  if (voice === 'silence') return silenceProvider()
  if (voice !== 'qwen') throw new Error(`озвучки «${voice}» нет; есть: silence, qwen`)
  if (qwenFile === undefined) throw new Error('для --voice qwen нужен файл настроек: --qwen <настройки.json>')
  const options: QwenOptions = JSON.parse(await readFile(resolve(base, qwenFile), 'utf8'))
  return qwenProvider(options)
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
      reel: { type: 'string', default: '1' },
      'video-profile': { type: 'string', default: 'youtube-16x9' },
      'reel-profile': { type: 'string', default: 'reels-9x16' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      print: { type: 'boolean', default: false },
    },
  })
  if (positionals.length !== 1) throw new Error(`нужен ровно один урок: ${USAGE}`)
  const reel = Number(values.reel)
  if (!Number.isInteger(reel) || reel < 1) throw new Error(`--reel — номер рилса с единицы, а не «${values.reel}»`)

  const result = await makeVideo(
    {
      lessonFile: resolve(base, positionals[0]!),
      language: values.lang,
      provider: await readProvider(values.voice, values.qwen),
      videoProfile: await readProfile(values['video-profile']),
      reelProfile: await readProfile(values['reel-profile']),
      reel,
      workRoot: resolve(base, values.out),
    },
    values.print ? printRun : undefined,
  )
  console.log(`папка урока: ${result.dir}`)
  if (!values.print) console.log(`ролик: ${result.videoFile}\nрилс: ${result.reelFile}`)
}

try {
  await main()
} catch (error) {
  // Человеку — одна строка с причиной, без стека: все наши ошибки уже называют место и что чинить.
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
