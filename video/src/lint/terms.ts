// Английские термины и аббревиатуры в тексте диктора всех уроков: сколько раз, в каких уроках и как их сейчас
// прочтёт голос. Владелец: «англицизмы слабенько делает, надо будет потом некоторые термины в ряд послушать и
// укоротить термины» — эта сводка выбирает, что слушать первым (частые), а предложения лежат в ru.proposals.json.
import { readFile } from 'node:fs/promises'
import type { LessonManifest } from '../contract.ts'
import { termPattern, type LexiconTerm } from '../voice/phrases.ts'
import { draftReading } from './lint.ts'

export interface TermUse {
  /** Самое частое написание. */
  term: string
  count: number
  /** id уроков, где встречается, по убыванию частоты. */
  lessons: string[]
  /** Чтение из словаря; null — словаря нет, голос получит латиницу. */
  spoken: string | null
  /** Черновое чтение по буквам или транслитом — если словаря нет. */
  draft: string
}

const TOKEN = /(?<![\p{L}\p{N}_])[0-9]*[A-Za-z][A-Za-z0-9_]*(?:[.\-'][A-Za-z0-9_]+)*/gu
// Код в обратных кавычках со знаками — это код, а не термин: его говорить словами, а не слушать.
const CODE_SPAN = /`([^`]*[^\w`\s-][^`]*|[^`]*\s[^`]*)`/g

export function collectTerms(manifests: LessonManifest[], lexicon: LexiconTerm[]): TermUse[] {
  const groups = new Map<string, { forms: Map<string, number>; lessons: Map<string, number> }>()
  const add = (form: string, lesson: string) => {
    const key = form.toLowerCase()
    const g = groups.get(key) ?? { forms: new Map(), lessons: new Map() }
    g.forms.set(form, (g.forms.get(form) ?? 0) + 1)
    g.lessons.set(lesson, (g.lessons.get(lesson) ?? 0) + 1)
    groups.set(key, g)
  }
  const longest = [...lexicon].filter((t) => /[A-Za-z]/.test(t.written)).sort((a, b) => b.written.length - a.written.length)
  for (const manifest of manifests) {
    for (const scene of manifest.scenes) {
      let text = scene.narration.replace(CODE_SPAN, (m) => ' '.repeat(m.length))
      // Термин словаря из нескольких слов («uv run», «kill -9») считается целым, а не по кускам.
      for (const term of longest) {
        text = text.replace(termPattern(term.written), (m) => {
          add(m, manifest.id)
          return ' '.repeat(m.length)
        })
      }
      for (const m of text.matchAll(TOKEN)) if (m[0].length >= 2) add(m[0], manifest.id)
    }
  }
  const byWritten = new Map(lexicon.map((t) => [t.written, t.spoken]))
  const top = <K>(m: Map<K, number>) => [...m.entries()].sort((a, b) => b[1] - a[1])
  return [...groups.values()]
    .map((g) => {
      const term = top(g.forms)[0][0]
      return {
        term,
        count: [...g.forms.values()].reduce((a, b) => a + b, 0),
        lessons: top(g.lessons).map(([id]) => id),
        spoken: byWritten.get(term) ?? null,
        draft: draftReading(term),
      }
    })
    .sort((a, b) => b.count - a.count || a.term.localeCompare(b.term))
}

/** Предложения короче или понятнее на слух: термин → варианты чтения (первый — лучший по мнению автора файла). */
export interface TermProposal {
  written: string
  variants: string[]
  note?: string
}

export async function loadProposals(language: string): Promise<TermProposal[]> {
  try {
    const file = await readFile(new URL(`../../lexicon/${language}.proposals.json`, import.meta.url), 'utf8')
    return (JSON.parse(file) as { terms: TermProposal[] }).terms
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
    throw error
  }
}
