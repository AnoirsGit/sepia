// Команда `npm run video:check -- <урок.md или папка урока>` из корня репозитория: проверка готовых mp4 перед
// публикацией. Печатает по каждому файлу строки ✔ / ! / ✘ и итог; есть хоть один ✘ — код выхода 1.
// Параметры — таблица команд в docs/video-pipeline.md. Ничего не пишет, никуда не ходит.
import { readFile, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { FileReport, LedgerEntry, Verdict } from '../contract.ts'
import { checkLesson, parseLedger } from '../check/check.ts'
import { probeLayout } from '../check/layout.ts'
import { machineWords, ownerWords } from '../check/personal.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { lessonId } from '../parse/block.ts'

const USAGE =
  'npm run video:check -- <урок.md | папка урока> [--date ГГГГ-ММ-ДД] [--ledger data/video/ledger.csv] ' +
  '[--personal data/video/personal.txt] [--voice recording] [--out data/video] [--no-layout] [--stills <папка>]'

const base = process.env.INIT_CWD ?? process.cwd()
const MARK: Record<Verdict, string> = { ok: '✔', warn: '!', fail: '✘' }

/** Сегодня по местному времени: публикация планируется по часам владельца, а не по UTC. */
function today(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

async function readLedger(file: string): Promise<LedgerEntry[] | null> {
  try {
    return parseLedger(await readFile(file, 'utf8'))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

/** Урок.md → его папка результатов; папка — как есть. */
async function lessonDir(arg: string, workRoot: string): Promise<string> {
  const path = resolve(base, arg)
  if (path.endsWith('.md')) return join(workRoot, lessonId(path))
  if (!(await stat(path).catch(() => null))?.isDirectory()) throw new Error(`«${arg}» — не урок.md и не папка: ${USAGE}`)
  return path
}

function print(reports: FileReport[]) {
  for (const report of reports) {
    console.log(`\n${report.name}.mp4 (${report.kind === 'video' ? 'длинный' : 'рилс'})`)
    for (const f of report.findings) console.log(`  ${MARK[f.verdict]} ${f.check}: ${f.detail}`)
  }
  const all = reports.flatMap((r) => r.findings)
  const fails = all.filter((f) => f.verdict === 'fail').length
  const warns = all.filter((f) => f.verdict === 'warn').length
  console.log(
    fails
      ? `\nСТОП: ${fails} ✘ — не публиковать, пока не исправлено; предупреждений: ${warns}.`
      : `\nМожно к листу владельца: ✘ нет, предупреждений ${warns}. Глазами остаётся то, чего скрипт не видит: обложка, чужое и личное в кадре, неточности урока.`,
  )
  return fails
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      date: { type: 'string', default: today() },
      ledger: { type: 'string' },
      personal: { type: 'string' },
      voice: { type: 'string' },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      'no-layout': { type: 'boolean', default: false },
      stills: { type: 'string' },
    },
  })
  if (positionals.length !== 1) throw new Error(`нужен ровно один урок: ${USAGE}`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(values.date)) throw new Error(`--date — день выхода ГГГГ-ММ-ДД, а не «${values.date}»`)
  const workRoot = resolve(base, values.out)
  const dir = await lessonDir(positionals[0]!, workRoot)
  // История и личный список — рядом с результатами, в data/: в git не попадают.
  const ledger = await readLedger(values.ledger ? resolve(base, values.ledger) : join(workRoot, 'ledger.csv'))
  const personal = await ownerWords(values.personal ? resolve(base, values.personal) : join(workRoot, 'personal.txt'))
  console.log(`папка урока: ${dir}\nдень выхода: ${values.date}`)
  const reports = await checkLesson({
    dir,
    date: values.date,
    ledger,
    personalWords: [...machineWords(VIDEO_DIR), ...personal],
    voice: values.voice ?? null,
    // Раскладка — стоп-кадры в браузере Remotion, около минуты на ролик; --stills кладёт их PNG рядом — смотреть глазами.
    layout: values['no-layout']
      ? null
      : (props, publicDir, name) => probeLayout(props, publicDir, values.stills ? join(resolve(base, values.stills), name) : null),
  })
  if (print(reports) > 0) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
