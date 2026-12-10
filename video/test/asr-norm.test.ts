// Нормализация перед CER — на настоящих парах «текст / что услышал Whisper» из ночного прогона lantern
// (asr-v3.txt шести уроков agent-execution): все 13 тогдашних флагов, разобранных руками. Ложные должны уйти,
// настоящие ошибки — остаться.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { judge } from '../src/voice/asr.ts'
import { dropTailHallucinations, spokenTokens } from '../src/voice/asr-norm.ts'
import { loadLexicon } from '../src/voice/phrases.ts'

const lexicon = await loadLexicon('ru')
const pairs: { scene: string; text: string; heard: string }[] = JSON.parse(
  readFileSync(new URL('./fixtures/asr-lantern.json', import.meta.url), 'utf8'),
)
const pair = (scene: string) => pairs.find((p) => p.scene === scene)!
// Сравнение идёт по буквам без пробелов: «на конец» и «наконец» — одно и то же.
const same = (a: string, b: string) => assert.equal(spokenTokens(a, lexicon).join(''), spokenTokens(b, lexicon).join(''), `${a} ≠ ${b}`)

test('числа: слова в любом падеже и цифры — одно и то же', () => {
  same('тридцать секунд', '30 секунд')
  same('заплатили за все триста восемьдесят пять кредитов', 'заплатили за все 385 кредитов')
  same('от семидесяти одного до семидесяти шести', 'от 71 до 76')
  same('на сороковой секунде', 'на 40 секунде')
  same('редакция двадцать третьего года', 'редакция 23-го года')
  same('семьдесят один процент', '71%')
  same('кадры ноль и один', 'кадры 0 и 1')
  same('тысяча сто', '1 100')
  same('две тысячи двадцать шесть', '2026')
  assert.notEqual(spokenTokens('семьдесят шесть', lexicon).join(''), spokenTokens('71', lexicon).join(''))
})

test('латиница и транслит: по словарю озвучки, по буквам, по звучанию', () => {
  same('эс-ди-кей от энтропик', 'SDK от Anthropic') // словарь озвучки, тот же, что у голоса
  same('эм-си-пи по эйч-ти-ти-пи', 'MCP по HTTP')
  same('поток эс-эс-и', 'поток ССЕ') // кириллица заглавными — по буквам
  same('убьём командой килл минус девять', 'убьем командой kill-9')
  same('П+э-пятьдесят', 'P50')
  same('Ар+енда', 'Оренда') // знак ударения и безударная «о»
  same('на конец: код', 'Наконец кот') // звонкая на конце, слова делятся иначе
  // Слова без словаря — общий транслит: не равно, но близко, и слово не считается пропавшим.
  // На короткой фразе пара букв ещё даёт CER выше порога, на целой сцене (03/s19 ниже) — нет.
  assert.deepEqual(judge('x', 'Разные только имена шага: у лэнгграфа и у рестейта.', 'Разные только имена шага у LandGraph и у Ристейта.', lexicon).lost, [])
})

test('галлюцинации на хвосте снимаются, только если текст сам так не кончается', () => {
  const ref = spokenTokens('Как получить ровно пропущенные события?', lexicon)
  const tail = (heard: string) => dropTailHallucinations(ref, spokenTokens(heard, lexicon), lexicon)
  assert.deepEqual(tail('Как получить ровно пропущенные события? Продолжение следует...'), ref)
  assert.deepEqual(tail('Как получить ровно пропущенные события? Ее.'), ref)
  assert.deepEqual(tail('Как получить ровно пропущенные события? Ее. Продолжение следует.'), ref)
  const own = spokenTokens('Продолжение следует', lexicon)
  assert.deepEqual(dropTailHallucinations(own, own, lexicon), own, 'текст сам так кончается — не трогаем')
})

test('lantern: 11 ложных флагов из 13 уходят', () => {
  const gone = ['01/s05', '01/s12', '03/s19', '04/s01', '04/s22', '04/s23', '04/s24', '05/s08', '06/s01', '06/s09', '06/s20', '06/s23']
  // 12 названий: 05/s11 остаётся флагом по другой причине (ниже), но его хвост «Продолжение следует» снят.
  for (const s of gone) {
    const p = pair(`agent-execution-${s}`)
    const j = judge(s, p.text, p.heard, lexicon)
    assert.equal(j.flag, false, `${s}: cer=${j.cer} нет: ${j.lost.join(', ')}`)
  }
})

test('lantern: спорное остаётся флагом — слово услышано как другое', () => {
  // «под которой код ходит в базу» → «под которой подходит в базу»: «код» не слышно — это стоит послушать.
  const p = pair('agent-execution-05/s11')
  const j = judge('s11', p.text, p.heard, lexicon)
  assert.equal(j.flag, true)
  assert.deepEqual(j.lost, ['кат'])
  assert.ok(j.cer < 0.05, 'хвост «Продолжение следует» снят, CER мал — флаг только за слово')
})

test('настоящие ошибки остаются: пропало слово «дубли», заменено число, пропал кусок', () => {
  const s06 = pair('agent-execution-06/s06')
  assert.equal(judge('s06', s06.text, s06.heard, lexicon).flag, false, 'как было — чисто')
  const noDubli = judge('s06', s06.text, s06.heard.replace('И дубли.', 'И.'), lexicon)
  assert.equal(noDubli.flag, true, 'пропало одно слово')
  assert.ok(noDubli.lost.includes('дубли'), `нет: ${noDubli.lost.join(', ')}`)

  const s12 = pair('agent-execution-06/s12')
  assert.equal(judge('s12', s12.text, s12.heard, lexicon).flag, false)
  const wrong = judge('s12', s12.text, s12.heard.replace('Дублей 0.', 'Дублей 6.'), lexicon)
  assert.equal(wrong.flag, true, '«ноль» прозвучал как «шесть»')
  assert.deepEqual(wrong.lost, ['0'])

  const cut = judge('s06', s06.text, s06.heard.replace('Сколько ждать итога?', ''), lexicon)
  assert.equal(cut.flag, true)
  assert.equal(cut.missingRun, 3)
})
