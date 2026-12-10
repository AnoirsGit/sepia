// Команда `npm run video:terms -- <урок.md>…` из корня: английские термины и аббревиатуры текста диктора — таблица
// «термин — как читается сейчас — сколько раз и где — что предложено». С `--listen <папка>` ещё и ролик для
// прослушки: перед каждым вариантом звучит его номер («двенадцать — плохо»), между вариантами секунда тишины.
// Голос — ESpeech под замком карты (`flock ~/.cache/gpu.lock`); ролик и таблица номеров кладутся в data/, не в git.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import type { EspeechOptions, LessonManifest } from '../contract.ts'
import { VIDEO_DIR } from '../film/render.ts'
import { cardinal } from '../lint/numbers.ts'
import { collectTerms, loadProposals, type TermUse } from '../lint/terms.ts'
import { BLOCK_SUMMARY, parseVideoBlock } from '../parse/block.ts'
import { spawnRun } from '../run.ts'
import { espeechProvider } from '../voice/espeech.ts'
import { loadLexicon } from '../voice/phrases.ts'
import { concatWavs, wavSeconds } from '../voice/wav.ts'

const USAGE =
  'npm run video:terms -- <урок.md>… [--top 60] [--listen data/video/terms] [--espeech data/espeech.json] [--cfg 2.5] [--post clarity] [--print]'
const base = process.env.INIT_CWD ?? process.cwd()

/** Фраза для прослушки: термин в середине нейтрального предложения — так он звучит, как в уроке, а не отдельно. */
// Тире перед термином — именительный падеж: «сборка» и «шлюз» звучат без натяжки, как бы ни склонялись.
const phrase = (spoken: string) => `Следующий термин — ${spoken}, запомни его.`

interface Item {
  number: number
  term: string
  spoken: string
  /** Чей вариант: «словарь», «предложение», «черновик» (по буквам или транслитом). */
  source: string
  count: number
}

function lessonsCell(t: TermUse) {
  const shown = t.lessons.slice(0, 3).join(', ')
  return t.lessons.length > 3 ? `${shown} и ещё ${t.lessons.length - 3}` : shown
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      lang: { type: 'string', default: 'ru' },
      top: { type: 'string', default: '60' },
      listen: { type: 'string' },
      espeech: { type: 'string', default: join(VIDEO_DIR, '..', 'data', 'espeech.json') },
      cfg: { type: 'string' },
      post: { type: 'string' },
      print: { type: 'boolean', default: false },
    },
  })
  if (positionals.length === 0) throw new Error(`нужен хотя бы один урок: ${USAGE}`)
  const top = Number(values.top)
  const lexicon = await loadLexicon(values.lang)
  const proposals = new Map((await loadProposals(values.lang)).map((p) => [p.written.toLowerCase(), p]))

  const manifests: LessonManifest[] = []
  for (const arg of positionals) {
    const path = resolve(base, arg)
    const markdown = await readFile(path, 'utf8')
    if (markdown.includes(BLOCK_SUMMARY)) manifests.push(parseVideoBlock(markdown, { path, language: values.lang }))
  }
  const terms = collectTerms(manifests, lexicon)
  const shown = terms.slice(0, top)

  console.log(`уроков ${manifests.length}, разных терминов ${terms.length}, упоминаний ${terms.reduce((s, t) => s + t.count, 0)}; первые ${shown.length}:\n`)
  console.log('| # | термин | сейчас для голоса | раз | уроков | где | предложение |')
  console.log('|---:|---|---|---:|---:|---|---|')
  for (const [i, t] of shown.entries()) {
    const now = t.spoken ? `«${t.spoken}» (словарь)` : `нет в словаре — латиница; черновик «${t.draft}»`
    const p = proposals.get(t.term.toLowerCase())
    const offer = p ? p.variants.map((v) => `«${v}»`).join(' / ') + (p.note ? ` — ${p.note}` : '') : ''
    console.log(`| ${i + 1} | ${t.term} | ${now} | ${t.count} | ${t.lessons.length} | ${lessonsCell(t)} | ${offer} |`)
  }

  if (!values.listen) return
  // Варианты: текущее чтение (словарь или черновик), затем предложения — без повторов, не больше трёх на термин.
  const items: Item[] = []
  for (const t of shown) {
    const variants: [string, string][] = [[t.spoken ?? t.draft, t.spoken ? 'словарь' : 'черновик']]
    for (const v of proposals.get(t.term.toLowerCase())?.variants ?? []) variants.push([v, 'предложение'])
    const seen = new Set<string>()
    for (const [spoken, source] of variants) {
      // Разница только в ударении — не новый вариант: RUAccent и так ставит своё, слушать одно и то же незачем.
      // Без знака ударения и в остальном то же — не новый вариант: RUAccent поставит своё. Со своим ударением — новый.
      const bare = (x: string) => x.replaceAll('\u0301', '')
      if (seen.has(spoken) || (!spoken.includes('\u0301') && [...seen].some((x) => bare(x) === spoken)) || seen.size >= 3) continue
      seen.add(spoken)
      items.push({ number: items.length + 1, term: t.term, spoken, source, count: t.count })
    }
  }
  const outDir = resolve(base, values.listen)
  await mkdir(outDir, { recursive: true })
  const table = ['| № | термин | как прочитано | откуда | раз в уроках | фраза |', '|---:|---|---|---|---:|---|']
  for (const it of items) table.push(`| ${it.number} | ${it.term} | ${it.spoken} | ${it.source} | ${it.count} | ${phrase(it.spoken)} |`)
  await writeFile(join(outDir, 'terms.md'), `# Термины на прослушку\n\nНомер звучит перед фразой; между фразами — секунда тишины.\n\n${table.join('\n')}\n`)
  await writeFile(join(outDir, 'terms.json'), JSON.stringify(items, null, 2) + '\n')
  console.log(`\nвариантов на прослушку: ${items.length}; таблица номеров — ${join(outDir, 'terms.md')}`)
  if (values.print) return

  const settings = JSON.parse(await readFile(resolve(base, values.espeech), 'utf8')) as Partial<EspeechOptions>
  const options: EspeechOptions = {
    python: process.env.SEPIA_ESPEECH_PYTHON ?? settings.python ?? 'python3',
    nfe: 64, speed: 0.92, seed: 42, post: 'clarity',
    ...settings,
    ...(values.cfg ? { cfg: Number(values.cfg) } : {}),
    ...(values.post ? { post: values.post as EspeechOptions['post'] } : {}),
  } as EspeechOptions
  options.cfg ??= 2.5
  const provider = espeechProvider(options)
  const work = join(outDir, 'phrases')
  await rm(work, { recursive: true, force: true })
  await mkdir(work, { recursive: true })
  const lines = items.flatMap((it) => [
    { id: `n${it.number}`, text: `Номер ${cardinal(it.number)}.`, language: 'ru' },
    { id: `p${it.number}`, text: phrase(it.spoken), language: 'ru' },
  ])
  await provider.synthesize(lines, work)
  // Сначала «номер + фраза» с короткой паузой, потом все пары через секунду тишины, фильтр голоса и −16 LUFS.
  const pairs: string[] = []
  for (const it of items) {
    const pair = join(work, `pair-${it.number}.wav`)
    await concatWavs([join(work, `n${it.number}.wav`), join(work, `p${it.number}.wav`)], 0.4, pair, spawnRun)
    pairs.push(pair)
  }
  const out = join(outDir, 'terms.wav')
  await concatWavs(pairs, 1.0, out, spawnRun, provider.lineFilter)
  console.log(`ролик: ${out} (${(await wavSeconds(out)).toFixed(0)} с), настройки: cfg ${options.cfg}, post ${options.post}`)
}

try {
  await main()
} catch (error) {
  console.error(`✘ ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}
