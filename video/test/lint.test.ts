// Проверка текста диктора до синтеза: числа словами, латиница и код, знаки, аббревиатуры, длина и темп.
// Всё на строках и маленьком уроке, без модели: правила — чистые функции «текст → замечания».
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { cardinal, decimalWords, percentWord, yearOrdinal } from '../src/lint/numbers.ts'
import { fixLesson, lintLesson, lintNarration, spellLetters, LINT_DEFAULTS } from '../src/lint/lint.ts'
import { collectTerms } from '../src/lint/terms.ts'
import { parseVideoBlock } from '../src/parse/block.ts'
import type { LexiconTerm } from '../src/voice/phrases.ts'

const lexicon: LexiconTerm[] = [
  { written: 'Python', spoken: 'па́йтон' },
  { written: 'p95', spoken: 'пи-девяно́сто пя́ть' },
  { written: 'API', spoken: 'эй-пи-а́й' },
]
const kinds = (text: string) => lintNarration(text, lexicon).map((f) => f.kind)

test('числа словами: количественные, тысячи, род', () => {
  assert.equal(cardinal(0), 'ноль')
  assert.equal(cardinal(21), 'двадцать один')
  assert.equal(cardinal(1100), 'одна тысяча сто')
  assert.equal(cardinal(8000), 'восемь тысяч')
  assert.equal(cardinal(4867), 'четыре тысячи восемьсот шестьдесят семь')
  assert.equal(cardinal(2_000_000), 'два миллиона')
  assert.equal(cardinal(2, 'f'), 'две')
})

test('дроби: «целых» и «десятых», а не «и»', () => {
  assert.equal(decimalWords('8', '8'), 'восемь целых восемь десятых')
  assert.equal(decimalWords('1', '2'), 'одна целая две десятых')
  assert.equal(decimalWords('0', '5'), 'ноль целых пять десятых')
  assert.equal(decimalWords('15', '75'), 'пятнадцать целых семьдесят пять сотых')
  assert.equal(decimalWords('2', '01'), 'две целых одна сотая')
})

test('год порядковым, падеж — по слову «год» или хвосту «-го»', () => {
  assert.equal(yearOrdinal(2026, 'nom'), 'две тысячи двадцать шестой')
  assert.equal(yearOrdinal(2026, 'prep'), 'две тысячи двадцать шестом')
  assert.equal(yearOrdinal(2023, 'gen'), 'две тысячи двадцать третьего')
  assert.equal(yearOrdinal(2000, 'prep'), 'двухтысячном')
  assert.equal(yearOrdinal(1991, 'nom'), 'тысяча девятьсот девяносто первый')
  assert.equal(percentWord('1'), 'процент')
  assert.equal(percentWord('3'), 'процента')
  assert.equal(percentWord('11'), 'процентов')
  assert.equal(percentWord('8,8'), 'процента')
})

test('время, минус и год исправляются сами, голое число — только подсказка', () => {
  const found = lintNarration('Встреча в 10:00, на улице -2, а в 2026 году всё иначе. Ждём 15 минут.', lexicon)
  const by = (text: string) => found.find((f) => f.text === text)!
  assert.equal(by('10:00').fix?.to, 'десять ноль-ноль')
  assert.equal(by('-2').fix?.to, 'минус два')
  assert.equal(by('2026 году').fix?.to, 'две тысячи двадцать шестом году')
  assert.equal(by('15').fix, undefined, 'падеж у числа угадать нельзя: «до 15 минут» — «пятнадцати»')
  assert.match(by('15').suggestion, /пятнадцать/)
  assert.ok(found.every((f) => f.kind === 'digits' && f.verdict === 'fail'))
})

test('дробь с запятой и «X и Y десятых» → «целых»', () => {
  const [comma] = lintNarration('Рост 8,8 процента.', lexicon)
  assert.equal(comma.fix?.to, 'восемь целых восемь десятых')
  const [said] = lintNarration('Рост — один и две десятых процента.', lexicon)
  assert.equal(said.kind, 'decimal')
  assert.equal(said.fix?.to, 'одна целая две десятых')
  assert.equal(lintNarration('Было восемь и восемь десятых.', lexicon)[0].fix?.to, 'восемь целых восемь десятых')
})

test('версия через точку — подсказка двумя чтениями, без автозамены', () => {
  const [found] = lintNarration('Нужен Python 3.12 и новее.', lexicon)
  assert.equal(found.text, '3.12')
  assert.equal(found.fix, undefined)
  assert.match(found.suggestion, /три точка двенадцать/)
})

test('словарь закрывает термин: Python и p95 не замечания', () => {
  assert.deepEqual(kinds('Python меряет p95 через API.'), [])
})

test('латиница без словаря: аббревиатура по буквам, слово — черновик', () => {
  const [dpo, rerank] = lintNarration('Метод DPO и reranker.', lexicon)
  assert.equal(dpo.kind, 'latin')
  assert.equal(dpo.verdict, 'fail')
  assert.match(dpo.suggestion, /ди-пи-о́/)
  assert.equal(rerank.text, 'reranker')
  assert.equal(spellLetters('SQL'), 'эс-кью-э́л')
})

test('код в тексте диктора — замечание целиком, а не по символам', () => {
  const found = lintNarration('Зови `Command(resume=True)` и жди.', lexicon)
  assert.deepEqual(found.map((f) => [f.kind, f.text]), [['code', 'Command(resume=True)']])
  // Одно слово в кавычках — это термин, его можно добавить в словарь.
  assert.deepEqual(kinds('Статус `queued` значит «в очереди».'), ['latin'])
  assert.deepEqual(kinds('Код `API` в кавычках.'), [])
})

test('знаки: процент с согласованием, номер, слэш и стрелка', () => {
  const found = lintNarration('Доля 35% и 3%. Задача № 5, путь A→B, и/или.', [...lexicon, { written: 'A', spoken: 'эй' }, { written: 'B', spoken: 'би' }])
  const texts = found.map((f) => `${f.kind}:${f.text}`)
  assert.ok(texts.includes('digits:35%'))
  assert.equal(found.find((f) => f.text === '35%')!.suggestion.includes('тридцать пять процентов'), true)
  assert.ok(texts.includes('symbol:№'))
  assert.ok(texts.includes('symbol:→'))
  assert.ok(texts.includes('symbol:/'))
  assert.equal(found.find((f) => f.text === '№')!.fix?.to, 'номер')
})

test('кириллическая аббревиатура и буква без ударения («пэ» читалось «по»)', () => {
  const found = lintNarration('ВВП растёт, а пэ-пятьдесят падает.', lexicon)
  const abbr = found.find((f) => f.kind === 'abbr')!
  assert.equal(abbr.text, 'ВВП')
  assert.match(abbr.suggestion, /вэ-вэ-пэ́/)
  const letter = found.find((f) => f.kind === 'letter')!
  assert.equal(letter.fix?.to, 'пэ́')
  assert.deepEqual(kinds('Словарь ИИ.'), ['abbr'])
  assert.deepEqual(lintNarration('ИИ', [{ written: 'ИИ', spoken: 'и-и́' }]), [])
})

test('длинное предложение — предупреждение с порогом из настроек', () => {
  const long = Array.from({ length: 30 }, () => 'слово').join(' ') + '.'
  assert.deepEqual(kinds(long), ['sentence'])
  assert.deepEqual(lintNarration(long, lexicon, { ...LINT_DEFAULTS, sentenceWords: 40 }), [])
})

const lesson = (scenes: { title: string; seconds: number; text: string }[]) =>
  [
    '# Урок',
    '',
    '<!-- private -->',
    '',
    '<details>',
    '<summary>Для видео: текст и структура</summary>',
    '',
    '**Ролик:** тест',
    '',
    '**Для кого:** тест',
    '',
    '**Название (варианты):** «Тест»',
    '',
    '**Описание одной строкой:** тест',
    '',
    ...scenes.flatMap((s, i) => [
      `**Сцена ${i + 1}. ${s.title}** · ${s.seconds} сек · рилс: «${s.title}»`,
      '',
      '| Текст диктора | Иллюстрация |',
      '|---|---|',
      `| ${s.text} | Картинка |`,
      '',
    ]),
    '**Нарезка на рилсы.**',
    '',
    '| Рилс | Сцены | Как назвать (варианты) | Подпись на экране |',
    '|---|---|---|---|',
    `| 1 | ${scenes[0].text.includes('в 10:00') ? '1 (до слов «в 10:00»)' : '1'} | «Тест» | тест |`,
    '',
    '</details>',
    '',
    '<!-- /private -->',
    '',
  ].join('\n')

const words = (n: number) => Array.from({ length: n }, (_, i) => (i % 10 === 9 ? 'слово.' : 'слово')).join(' ')

test('урок: замечания по сценам, темп и длина с настраиваемым потолком', () => {
  const md = lesson([
    { title: 'Начало', seconds: 13, text: 'Старт в 10:00 и ещё раз в 11:00. ' + words(20) },
    { title: 'Густо', seconds: 30, text: words(100) },
  ])
  const manifest = parseVideoBlock(md, { path: 'курс/урок.md', language: 'ru' })
  const report = lintLesson(manifest, lexicon, { ...LINT_DEFAULTS, maxWords: 100 })
  assert.equal(report.words, 128)
  const tempo = report.findings.find((f) => f.kind === 'tempo')!
  assert.equal(tempo.scene, 2)
  assert.match(tempo.message, /200 слов в минуту/)
  assert.ok(report.findings.some((f) => f.kind === 'length' && f.scene === null))
  assert.equal(report.findings.filter((f) => f.kind === 'digits' && f.scene === 1).length, 2)
  assert.equal(lintLesson(manifest, lexicon).findings.some((f) => f.kind === 'length'), false, 'по умолчанию потолок 1200')
})

test('--fix: правит только текст диктора, рилс «до слов» следует за правкой, урок разбирается', () => {
  const md = lesson([{ title: 'Начало', seconds: 20, text: 'Старт в 10:00, рост 8,8 процента, финиш -2.' }])
  const manifest = parseVideoBlock(md, { path: 'курс/урок.md', language: 'ru' })
  const { markdown, applied } = fixLesson(md, manifest, lexicon)
  assert.equal(applied.length, 3)
  assert.match(markdown, /\| Старт в десять ноль-ноль, рост восемь целых восемь десятых процента, финиш минус два\. \| Картинка \|/)
  assert.match(markdown, /\(до слов «в десять ноль-ноль»\)/)
  const again = parseVideoBlock(markdown, { path: 'курс/урок.md', language: 'ru' })
  assert.equal(lintLesson(again, lexicon).findings.filter((f) => f.fix).length, 0)
})

test('термины: счёт, уроки, текущее чтение из словаря', () => {
  const a = parseVideoBlock(lesson([{ title: 'А', seconds: 20, text: 'Python и `reranker`, снова Python.' }]), { path: 'к/а.md', language: 'ru' })
  const b = parseVideoBlock(lesson([{ title: 'Б', seconds: 20, text: 'В python есть DPO.' }]), { path: 'к/б.md', language: 'ru' })
  const terms = collectTerms([a, b], lexicon)
  assert.deepEqual(
    terms.map((t) => [t.term, t.count, t.lessons.length, t.spoken]),
    [
      ['Python', 3, 2, 'па́йтон'],
      ['DPO', 1, 1, null],
      ['reranker', 1, 1, null],
    ],
  )
})

const cliFile = fileURLToPath(new URL('../src/cli/lint.ts', import.meta.url))

test('команда: сцена и подсказка в выводе, ✘ — код 1, --fix пишет копию, а урок не трогает', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sepia-lint-'))
  const file = join(dir, 'урок.md')
  const md = lesson([{ title: 'Начало', seconds: 20, text: 'Старт в 10:00 и ещё немного слов для темпа сцены.' }])
  await writeFile(file, md)
  const run = spawnSync(process.execPath, [cliFile, file, '--fix', '--out', join(dir, 'out')], { encoding: 'utf8' })
  assert.equal(run.status, 1, run.stderr)
  assert.match(run.stdout, /сцена 1 «Начало»/)
  assert.match(run.stdout, /«10:00» → «десять ноль-ноль»/)
  assert.equal(await readFile(file, 'utf8'), md, 'урок не тронут')
  const copy = await readFile(join(dir, 'out', dir.split('/').at(-1)!, 'урок', 'lint', 'урок.md'), 'utf8')
  assert.match(copy, /десять ноль-ноль/)
})

test('после «до», «с», «от» число не в именительном — автозамены нет, только подсказка', () => {
  const found = lintNarration('Работает до 10:00, вырос с 8,8 до 9,3.', lexicon)
  assert.deepEqual(found.map((f) => [f.text, Boolean(f.fix)]), [['10:00', false], ['8,8', false], ['9,3', false]])
  assert.match(found[0].suggestion, /падеж/)
})

test('черновое чтение: без гласных — по буквам, «немая e» удлиняет гласную', async () => {
  const { draftReading } = await import('../src/lint/lint.ts')
  assert.equal(draftReading('ssh'), 'эс-эс-э́йч')
  assert.equal(draftReading('timeout'), 'таймаут')
  assert.equal(draftReading('max_retries').split('-')[0], 'макс')
})
