import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyLexicon, loadLexicon, splitPhrases } from '../src/voice/phrases.ts'

const words = (text: string) => text.split(/\s+/).filter(Boolean).length

test('фразы: режутся по концу предложения, знаки остаются при своей фразе', () => {
  assert.deepEqual(splitPhrases('Сложи числа. Ждёшь три? Нет! Ответ… в конце.'), ['Сложи числа.', 'Ждёшь три?', 'Нет!', 'Ответ… в конце.'])
  assert.deepEqual(splitPhrases('Вопрос: «а так можно?» Можно.'), ['Вопрос: «а так можно?»', 'Можно.'])
})

test('фразы: точка внутри слова и сокращения с точкой предложение не обрывают', () => {
  assert.deepEqual(splitPhrases('Открой CLAUDE.md и llama.cpp, т. е. оба файла. Дальше.'), ['Открой CLAUDE.md и llama.cpp, т. е. оба файла.', 'Дальше.'])
  assert.deepEqual(splitPhrases('Числа, даты и т. д. в конце. См. ниже, напр. Python.'), ['Числа, даты и т. д. в конце.', 'См. ниже, напр. Python.'])
  assert.deepEqual(splitPhrases('Слитно т.е. Python, т.к. Node и англ. Docker, e.g. Go vs. Rust. Конец.'), ['Слитно т.е. Python, т.к. Node и англ. Docker, e.g. Go vs. Rust.', 'Конец.'])
})

test('фразы: предложение длиннее 40 слов режется по запятым и тире, ни одно слово не теряется', () => {
  const part = (n: number, end: string) => Array.from({ length: n }, (_, i) => `слово${i}`).join(' ') + end
  const long = `${part(15, ',')} ${part(15, '')} — ${part(15, ',')} ${part(10, '.')}`
  const phrases = splitPhrases(long)
  assert.ok(phrases.length > 1, 'длинное предложение разрезано')
  for (const p of phrases) assert.ok(words(p) <= 40, `${words(p)} слов: ${p}`)
  assert.equal(phrases.join(' '), long)
  assert.ok(phrases[0]!.endsWith('—'), 'тире остаётся в конце своей фразы')
  // Короткое предложение с запятыми не трогаем.
  assert.deepEqual(splitPhrases('Раз, два — три.'), ['Раз, два — три.'])
})

test('словарь: целое слово, термин в обратных кавычках, длинные раньше коротких', () => {
  const lexicon = [
    { written: 'toml', spoken: 'то́мл' },
    { written: 'pyproject.toml', spoken: 'па́йпроджект-то́мл' },
    { written: 'Python', spoken: 'па́йтон' },
    { written: 'uv run', spoken: 'ю-ви́ ра́н' },
    { written: 'KV', spoken: 'кей-ви́' },
  ]
  assert.equal(applyLexicon('Python. Pythonista и CPython не трогаем.', lexicon), 'па́йтон. Pythonista и CPython не трогаем.')
  assert.equal(applyLexicon('Файл `pyproject.toml`, а не toml.', lexicon), 'Файл `па́йпроджект-то́мл`, а не то́мл.')
  assert.equal(applyLexicon('Команда uv run и KV-кэш.', lexicon), 'Команда ю-ви́ ра́н и кей-ви́-кэш.')
  assert.equal(applyLexicon('Модуль Python.org не слово.', lexicon), 'Модуль Python.org не слово.')
})

test('словарь ru: 124 термина без повторов, у каждого есть чтение', async () => {
  const lexicon = await loadLexicon('ru')
  assert.equal(lexicon.length, 124)
  assert.equal(new Set(lexicon.map((t) => t.written)).size, 124)
  for (const t of lexicon) assert.ok(t.written.length > 0 && t.spoken.length > 0, t.written)
  assert.equal(applyLexicon('Сложи в Python одну десятую.', lexicon), 'Сложи в па́йтон одну десятую.')
  // Термин с пробелом и минусом — целиком: «-9» не должно остаться цифрой для голоса.
  assert.equal(applyLexicon('убит командой kill -9.', lexicon), 'убит командой ки́лл ми́нус де́вять.')
  assert.deepEqual(await loadLexicon('xx'), [], 'словаря нет — текст идёт как есть')
})
