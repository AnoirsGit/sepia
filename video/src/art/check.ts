// Проверка раскадровки (art.json): файл пишет человек или агент, и ошибка в нём должна остановить сборку с
// понятным местом («сцена 4, бит 2: …»), а не дать пустой кадр посреди ролика.
import type { Art, ArtItem, ArtPanel, ArtPlacement, ArtTone, CheckLessonArt, LessonArt } from '../contract.ts'

const TONES: ArtTone[] = ['ok', 'fail', 'muted', 'accent']
const KINDS = ['flow', 'layers', 'cards', 'checklist', 'compare', 'tree', 'question', 'terms', 'image']

type Obj = Record<string, unknown>
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v)

function fail(place: string, what: string): never {
  throw new Error(`раскадровка, ${place}: ${what}`)
}

function str(o: Obj, key: string, place: string, optional = false): string | undefined {
  const v = o[key]
  if (v === undefined && optional) return undefined
  if (typeof v !== 'string' || v.trim() === '') fail(place, `«${key}» — непустая строка`)
  return v
}

function tone(o: Obj, place: string, optional = true): ArtTone | undefined {
  const v = o.tone
  if (v === undefined && optional) return undefined
  if (!TONES.includes(v as ArtTone)) fail(place, `«tone» — одно из ${TONES.join(', ')}`)
  return v as ArtTone
}

function item(v: unknown, place: string): ArtItem {
  if (typeof v === 'string') return { text: v } // короткая запись: строка вместо { "text": … }
  if (!isObj(v)) fail(place, 'элемент — строка или { "text", "note"?, "tone"? }')
  const result: ArtItem = { text: str(v, 'text', place)! }
  const note = str(v, 'note', place, true)
  const t = tone(v, place)
  if (note !== undefined) result.note = note
  if (t !== undefined) result.tone = t
  return result
}

function list<T>(o: Obj, key: string, place: string, each: (v: unknown, place: string) => T): T[] {
  const v = o[key]
  if (!Array.isArray(v) || v.length === 0) fail(place, `«${key}» — непустой список`)
  return v.map((x, i) => each(x, `${place}, ${key}[${i}]`))
}

function art(v: unknown, place: string): Art {
  if (!isObj(v)) fail(place, 'бит — объект с полем «kind»')
  const kind = v.kind
  if (typeof kind !== 'string' || !KINDS.includes(kind)) fail(place, `«kind» — одно из ${KINDS.join(', ')}`)
  const caption = str(v, 'caption', place, true)
  const withCaption = <T extends object>(a: T) => (caption === undefined ? a : { ...a, caption })
  const title = str(v, 'title', place, true)
  const withTitle = <T extends object>(a: T) => (title === undefined ? a : { ...a, title })
  switch (kind) {
    case 'flow': {
      const nodes = list(v, 'nodes', place, item)
      if (nodes.length < 2) fail(place, 'у «flow» хотя бы два узла')
      return withCaption(v.over === undefined ? { kind, nodes } : { kind, nodes, over: item(v.over, `${place}, over`) })
    }
    case 'layers':
      return withCaption(withTitle({ kind, layers: list(v, 'layers', place, item) }))
    case 'cards': {
      if (v.stack !== undefined && typeof v.stack !== 'boolean') fail(place, '«stack» — true или false')
      const cards = list(v, 'cards', place, item)
      return withCaption(v.stack === true ? { kind, cards, stack: true } : { kind, cards })
    }
    case 'tree':
      return withCaption(withTitle({ kind, entries: list(v, 'entries', place, item) }))
    case 'checklist': {
      const rows = list(v, 'rows', place, (r, p) => {
        if (!isObj(r)) fail(p, 'строка — { "text", "value", "tone" }')
        return { text: str(r, 'text', p)!, value: str(r, 'value', p)!, tone: tone(r, p, false)! }
      })
      return withCaption(withTitle({ kind, rows }))
    }
    case 'compare': {
      const panels = list(v, 'panels', place, (p, at): ArtPanel => {
        if (!isObj(p)) fail(at, 'окно — { "title", "lines", "verdict"? }')
        const panel: ArtPanel = { title: str(p, 'title', at)!, lines: list(p, 'lines', at, item) }
        if (p.verdict !== undefined) panel.verdict = item(p.verdict, `${at}, verdict`)
        return panel
      })
      if (panels.length > 3) fail(place, 'у «compare» не больше трёх окон: больше в кадре не прочесть')
      const between = str(v, 'between', place, true)
      return withCaption(between === undefined ? { kind, panels } : { kind, panels, between })
    }
    case 'question': {
      const answer = str(v, 'answer', place, true)
      const t = tone(v, place)
      return { kind, text: str(v, 'text', place)!, ...(answer === undefined ? {} : { answer }), ...(t === undefined ? {} : { tone: t }) }
    }
    case 'terms':
      return { kind, terms: list(v, 'terms', place, (t, p) => (typeof t === 'string' && t !== '' ? t : fail(p, 'термин — строка'))) }
    default: {
      // image: путь — внутри папки art/, без выхода наверх: файл копируется в папку рендера под тем же именем.
      const file = str(v, 'file', place)!
      if (file.startsWith('/') || file.split('/').includes('..')) fail(place, '«file» — путь внутри папки art/, без «..»')
      const prompt = str(v, 'prompt', place, true)
      const seed = v.seed
      if (seed !== undefined && !Number.isInteger(seed)) fail(place, '«seed» — целое число')
      const placement = v.placement
      if (placement !== undefined && placement !== 'full' && placement !== 'background') fail(place, '«placement» — full или background')
      const depth = str(v, 'depth', place, true)
      return withCaption({
        kind: 'image' as const,
        file,
        ...(prompt === undefined ? {} : { prompt }),
        ...(seed === undefined ? {} : { seed: seed as number }),
        ...(placement === undefined ? {} : { placement: placement as ArtPlacement }),
        ...(depth === undefined ? {} : { depth }),
      })
    }
  }
}

export const checkLessonArt: CheckLessonArt = (value, lessonId) => {
  if (!isObj(value)) fail('файл', 'ожидался объект { "version", "lessonId", "scenes" }')
  if (value.version !== 1) fail('файл', `версия ${String(value.version)}, а умеем 1`)
  if (value.lessonId !== lessonId) fail('файл', `она для урока «${String(value.lessonId)}», а собираем «${lessonId}»`)
  if (!isObj(value.scenes)) fail('файл', '«scenes» — объект: номер сцены → бит или список битов')
  const scenes: LessonArt['scenes'] = {}
  for (const [key, beats] of Object.entries(value.scenes)) {
    if (!/^[1-9]\d*$/.test(key)) fail(`сцена «${key}»`, 'ключ — номер сцены: «1», «2»…')
    const list = Array.isArray(beats) ? beats : [beats]
    if (list.length === 0) fail(`сцена ${key}`, 'пустой список битов')
    const checked = list.map((b, i) => art(b, list.length === 1 ? `сцена ${key}` : `сцена ${key}, бит ${i + 1}`))
    // Фон — подложка всей сцены, а не бит: двум фонам негде лечь рядом.
    if (checked.filter((b) => b.kind === 'image' && b.placement === 'background').length > 1) fail(`сцена ${key}`, 'одна картинка фоном на сцену')
    scenes[key] = checked
  }
  return { version: 1, lessonId, scenes }
}

/** Биты сцены из раскадровки или, если записи нет, из описания. */
export function sceneArt(art: LessonArt | null | undefined, scene: number): Art[] | null {
  const beats = art?.scenes[String(scene)]
  if (beats === undefined) return null
  return Array.isArray(beats) ? beats : [beats]
}
