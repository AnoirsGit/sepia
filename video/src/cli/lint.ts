// Команда `npm run video:lint -- <урок.md>…` из корня: проверка текста диктора до синтеза — что ESpeech прочтёт не
// так, в какой сцене и как переписать. Один урок — подробно; несколько — таблица «урок — сколько замечаний какого
// вида» (подробно — с --all). `--fix` пишет копию урока с безопасными заменами в data/, сам урок не трогает:
// уроки живут в атласе, а атлас из sepia только читается. Есть ✘ — код выхода 1.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { VIDEO_DIR } from '../film/render.ts'
import { KIND_LABEL, LINT_DEFAULTS, fixLesson, lintLesson, type LessonLint, type LintFinding, type LintKind, type LintOptions } from '../lint/lint.ts'
import { BLOCK_SUMMARY, lessonId, parseVideoBlock } from '../parse/block.ts'
import { loadLexicon } from '../voice/phrases.ts'

const USAGE =
  'npm run video:lint -- <урок.md>… [--fix] [--out data/video] [--max-words 1200] [--sentence-words 25] [--wpm 123] [--all] [--lang ru]'
const base = process.env.INIT_CWD ?? process.cwd()
const KINDS = Object.keys(KIND_LABEL) as LintKind[]
const minutes = (seconds: number) => (seconds / 60).toFixed(1).replace('.', ',')

/** Одинаковые замечания сцены («10:00» трижды) — одной строкой с «×3». */
function grouped(findings: LintFinding[]): { f: LintFinding; n: number }[] {
  const out = new Map<string, { f: LintFinding; n: number }>()
  for (const f of findings) {
    const key = `${f.scene}|${f.kind}|${f.text}`
    const seen = out.get(key)
    if (seen) seen.n++
    else out.set(key, { f, n: 1 })
  }
  return [...out.values()]
}

function line({ f, n }: { f: LintFinding; n: number }): string {
  const mark = f.verdict === 'fail' ? '✘' : '!'
  const times = n > 1 ? ` ×${n}` : ''
  if (f.fix) return `${mark} ${KIND_LABEL[f.kind]} «${f.text}» → «${f.fix.to}»${times} [--fix]: ${f.message}`
  return `${mark} ${KIND_LABEL[f.kind]} «${f.text}»${times}: ${f.message}. Как: ${f.suggestion}`
}

function printDetails(report: LessonLint, titles: Map<number, string>) {
  console.log(`\n${report.id}: сцен ${report.scenes}, слов ${report.words} ≈ ${minutes(report.seconds)} мин голосом`)
  const whole = report.findings.filter((f) => f.scene === null)
  if (whole.length) {
    console.log('  весь урок')
    for (const g of grouped(whole)) console.log(`    ${line(g)}`)
  }
  for (const [number, title] of titles) {
    const mine = report.findings.filter((f) => f.scene === number)
    if (mine.length === 0) continue
    console.log(`  сцена ${number} «${title}»`)
    for (const g of grouped(mine)) console.log(`    ${line(g)}`)
  }
  if (report.findings.length === 0) console.log('  ✔ замечаний нет')
}

function printTable(reports: LessonLint[]) {
  const used = KINDS.filter((k) => reports.some((r) => r.findings.some((f) => f.kind === k)))
  console.log(`\n| урок | слов | мин | ${used.map((k) => KIND_LABEL[k]).join(' | ')} | исправимо --fix |`)
  console.log(`|---|---:|---:|${used.map(() => '---:|').join('')}---:|`)
  const total = (fs: LintFinding[]) => used.map((k) => fs.filter((f) => f.kind === k).length || '')
  for (const r of reports) {
    console.log(`| ${r.id} | ${r.words} | ${minutes(r.seconds)} | ${total(r.findings).join(' | ')} | ${r.findings.filter((f) => f.fix).length || ''} |`)
  }
  const all = reports.flatMap((r) => r.findings)
  console.log(`| **всего** | ${reports.reduce((s, r) => s + r.words, 0)} | | ${total(all).join(' | ')} | ${all.filter((f) => f.fix).length} |`)
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string', default: 'ru' },
      fix: { type: 'boolean', default: false },
      out: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'video') },
      all: { type: 'boolean', default: false },
      'max-words': { type: 'string' },
      'sentence-words': { type: 'string' },
      wpm: { type: 'string' },
    },
  })
  if (positionals.length === 0) throw new Error(`нужен хотя бы один урок: ${USAGE}`)
  const num = (v: string | undefined, fallback: number, name: string) => {
    if (v === undefined) return fallback
    const n = Number(v)
    if (!Number.isFinite(n) || n <= 0) throw new Error(`--${name} — число больше нуля, а не «${v}»`)
    return n
  }
  const options: LintOptions = {
    ...LINT_DEFAULTS,
    maxWords: num(values['max-words'], LINT_DEFAULTS.maxWords, 'max-words'),
    sentenceWords: num(values['sentence-words'], LINT_DEFAULTS.sentenceWords, 'sentence-words'),
    wordsPerMinute: num(values.wpm, LINT_DEFAULTS.wordsPerMinute, 'wpm'),
  }
  const lexicon = await loadLexicon(values.lang)
  const outRoot = resolve(base, values.out)
  const reports: LessonLint[] = []
  let broken = 0
  for (const arg of positionals) {
    const path = resolve(base, arg)
    const markdown = await readFile(path, 'utf8')
    if (!markdown.includes(BLOCK_SUMMARY)) continue // блока «Для видео» нет — проверять нечего
    let manifest
    try {
      manifest = parseVideoBlock(markdown, { path, language: values.lang })
    } catch (error) {
      console.log(`✘ ${arg}: блок не разбирается — ${(error as Error).message}`)
      broken++
      continue
    }
    const report = lintLesson(manifest, lexicon, options)
    reports.push(report)
    if (positionals.length === 1 || values.all) printDetails(report, new Map(manifest.scenes.map((s) => [s.number, s.title])))

    if (values.fix) {
      const { markdown: fixed, applied } = fixLesson(markdown, manifest, lexicon, options)
      if (applied.length === 0) continue
      const copy = join(outRoot, lessonId(path), 'lint', basename(path))
      if (copy === path) throw new Error(`копия совпала с уроком (${copy}): урок не перезаписывается`)
      await mkdir(dirname(copy), { recursive: true })
      await writeFile(copy, fixed)
      console.log(`  копия с правками (${applied.length}): ${copy} — сверь с уроком (diff) и перенеси в атлас сам`)
    }
  }
  if (reports.length > 1) printTable(reports)
  const all = reports.flatMap((r) => r.findings)
  const fails = all.filter((f) => f.verdict === 'fail').length
  const warns = all.length - fails
  const fixable = all.filter((f) => f.fix).length
  console.log(`\nуроков ${reports.length}${broken ? `, не разобрано ${broken}` : ''}: ✘ ${fails}, ! ${warns}; исправимо --fix: ${fixable}`)
  if (fails > 0 || broken > 0) process.exitCode = 1
}

try {
  await main()
} catch (error) {
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
