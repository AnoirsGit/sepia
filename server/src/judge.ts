// Шаг 13а: разбор ответа модели-судьи. Судья обязан вернуть строгий JSON вердикта `{ pass, score, reasons }`.
//
// Чистый модуль: строка на входе, вердикт или причина отказа на выходе, без исключений. Кривой ответ — это не
// падение воркера, а исход шага: исполнитель пишет его как `failed` с видом `bad_answer` (execute.ts, collectText).
//
// Почему мягко снаружи и строго внутри. Маленькая модель любит обернуть JSON в ```json … ``` или сказать фразу до и
// после — это не меняет смысла, и такой ответ принимается. А сам объект проверяется строго: ровно три поля, нужных
// типов, без лишних. Лишнее поле, строка вместо числа, пустой список доводов — признак, что судья поплыл; такой ответ
// не превращается ни в «годна», ни в «брак», а становится видимым сбоем, который считает журнал.
import { z } from 'zod'
import type { Verdict } from '../../shared/types.ts'

const verdictSchema = z.strictObject({
  pass: z.boolean(),
  score: z.number().min(0).max(10),
  reasons: z.array(z.string().trim().min(1)).min(1),
})

/**
 * Все объекты `{…}` верхнего уровня в тексте, по порядку. Скобка внутри строки JSON — не скобка: «надпись "}{"» не
 * рвёт объект. Незакрытый объект (ответ обрезан по max_length) не попадает в список.
 */
function objectsIn(text: string): string[] {
  const found: string[] = []
  let depth = 0
  let start = -1
  let inString = false
  let escaped = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"' && depth > 0) inString = true
    else if (ch === '{') { if (depth++ === 0) start = i }
    else if (ch === '}' && depth > 0 && --depth === 0) found.push(text.slice(start, i + 1))
  }
  return found
}

/** Причина отказа схемы словами: какое поле и что с ним. */
function whyNot(issues: z.core.$ZodIssue[]): string {
  return issues.map((i) => {
    if (i.code === 'unrecognized_keys') return `лишние поля: ${i.keys.join(', ')}`
    const at = i.path.join('.') || 'корень'
    return `${at}: ${i.message}`
  }).join('; ')
}

/**
 * Ответ судьи → вердикт или причина, почему вердикта нет. Ищет в тексте объекты JSON; годным считается тот, что
 * проходит схему. Несколько разных годных вердиктов — противоречие, а не выбор первого: какой из них правда, решать
 * нечем. Один и тот же вердикт, повторённый дважды, противоречием не считается.
 */
export function parseVerdict(text: string): { verdict: Verdict } | { error: string } {
  if (text.trim() === '') return { error: 'ответ пустой' }
  const candidates = objectsIn(text)
  if (!candidates.length) return { error: 'JSON нет: в ответе ни одного закрытого объекта {…}' }
  const verdicts: Verdict[] = []
  let firstWhy = ''
  for (const c of candidates) {
    let raw: unknown
    try {
      raw = JSON.parse(c)
    } catch (e) {
      firstWhy ||= `не JSON (${e instanceof Error ? e.message : String(e)})`
      continue
    }
    const parsed = verdictSchema.safeParse(raw)
    if (parsed.success) verdicts.push({ pass: parsed.data.pass, score: parsed.data.score, reasons: parsed.data.reasons })
    else firstWhy ||= `не вердикт (${whyNot(parsed.error.issues)})`
  }
  if (!verdicts.length) return { error: firstWhy }
  const same = new Set(verdicts.map((v) => JSON.stringify(v)))
  if (same.size > 1) return { error: `несколько разных вердиктов в одном ответе (${same.size}) — какой из них правда, решать нечем` }
  return { verdict: verdicts[0]! }
}

/** Один размеченный случай: твой вердикт по рубрике и вердикт судьи (`null` — вердикта нет: кривой ответ, `unknown`). */
export interface Labeled {
  human: boolean // true — годна
  judge: boolean | null
}

/**
 * Сверка судьи с разметкой человека — `judge_check` урока roadmap-ai-native/09-evals. «Положительный» случай — провал
 * (картинка не годна): TPR — какую долю настоящих провалов судья поймал, TNR — какую долю годных верно пропустил.
 * Простое согласие — для сравнения: на разметке, где провалов мало, оно высокое и у бесполезного судьи. Каппа —
 * согласие сверх случайного, округлена до сотых, как в уроке.
 *
 * Нет вердикта — ошибка судьи в обе стороны: провал он не поймал, годную не пропустил. Для каппы это третье значение,
 * которого у человека не бывает. Делить не на что (провалов или годных в разметке нет, случайное совпадение = 1) — null:
 * число не выдумывается, разметка для такой сверки негодна.
 */
export function judgeCheck(cases: Labeled[]): { n: number; tpr: number | null; tnr: number | null; agreement: number | null; kappa: number | null; noVerdict: number } {
  const n = cases.length
  const fails = cases.filter((c) => !c.human)
  const goods = cases.filter((c) => c.human)
  const tpr = fails.length ? fails.filter((c) => c.judge === false).length / fails.length : null
  const tnr = goods.length ? goods.filter((c) => c.judge === true).length / goods.length : null
  if (!n) return { n, tpr, tnr, agreement: null, kappa: null, noVerdict: 0 }
  const po = cases.filter((c) => c.judge === c.human).length / n
  const count = (pick: (c: Labeled) => boolean | null, v: boolean | null) => cases.filter((c) => pick(c) === v).length
  const pe = ([true, false, null] as const).reduce((a, v) => a + count((c) => c.human, v) * count((c) => c.judge, v), 0) / n ** 2
  const kappa = pe === 1 ? null : Math.round(((po - pe) / (1 - pe)) * 100) / 100
  return { n, tpr, tnr, agreement: po, kappa, noVerdict: cases.filter((c) => c.judge === null).length }
}
