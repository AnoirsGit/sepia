// Проверка папки урока перед публикацией: каждый mp4 из out/ рядом со своим film/*.json, манифестом и озвучкой.
// Собирает факты (ffprobe, ffmpeg, файлы) и отдаёт их чистым правилам из rules.ts. Ничего не пишет и не публикует.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FileReport, FilmProps, Finding, LayoutProbe, LedgerEntry, LessonManifest, MarginProbe } from '../contract.ts'
import { voiceLines } from '../voice/lines.ts'
import { findPersonal, type Text } from './personal.ts'
import { probeAudio, probeMargins, probeMedia } from './probe.ts'
import {
  checkAiLabel,
  checkAudio,
  checkCaptions,
  checkFormat,
  checkLayout,
  checkPlaceholder,
  checkSafeZone,
  checkSchedule,
  checkTempo,
  checkTemplate,
  sceneSpans,
} from './rules.ts'

export interface CheckRequest {
  dir: string // папка урока: `data/video/<папка>/<урок>`
  date: string // день выхода `YYYY-MM-DD`: с ним сверяется история
  ledger: LedgerEntry[] | null // история публикаций; null — файла нет
  personalWords: string[] // имя, логин, машина — то, чего не должно быть в публичном
  voice: string | null // провайдер озвучки; null — понять по папке voice/
  // Замер раскладки по стоп-кадрам (src/check/layout.ts: браузер Remotion). Не задан — раскладку не смотрим вовсе
  // (тесты без браузера); null — смотреть глазами, в отчёте «!» (`--no-layout`).
  layout?: ((props: FilmProps, publicDir: string, name: string) => Promise<LayoutProbe[]>) | null
}

/**
 * История публикаций из CSV: первая строка — названия столбцов, нужны `date`, `kind`, `title`, остальные
 * (площадка, ссылка, просмотры) проверке не нужны и не мешают. Поле в кавычках может содержать запятую.
 */
export function parseLedger(csv: string): LedgerEntry[] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const endField = () => {
    row.push(field)
    field = ''
  }
  const endRow = () => {
    endField()
    rows.push(row)
    row = []
  }
  for (let i = 0; i < csv.length; i++) {
    const c = csv[i]!
    if (quoted) {
      // Внутри кавычек запятая и перевод строки — часть поля; две кавычки подряд — одна кавычка.
      if (c === '"' && csv[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ',') endField()
    else if (c === '\n') endRow()
    else if (c !== '\r') field += c
  }
  if (field !== '' || row.length) endRow()
  const [head, ...body] = rows.filter((r) => r.some((f) => f.trim() !== ''))
  if (!head) return []
  const col = (name: string) => {
    const i = head.map((h) => h.trim()).indexOf(name)
    if (i === -1) throw new Error(`ledger.csv: нет столбца «${name}»; нужны date, kind, title (lesson — по желанию)`)
    return i
  }
  const [date, kind, title] = [col('date'), col('kind'), col('title')]
  const lesson = head.map((h) => h.trim()).indexOf('lesson')
  return body.map((r, n) => {
    const entry = { date: r[date]?.trim() ?? '', kind: r[kind]?.trim() as LedgerEntry['kind'], lesson: lesson === -1 ? '' : (r[lesson]?.trim() ?? ''), title: r[title]?.trim() ?? '' }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(entry.date)) throw new Error(`ledger.csv, строка ${n + 2}: дата «${entry.date}» не в виде ГГГГ-ММ-ДД`)
    if (entry.kind !== 'video' && entry.kind !== 'reel') throw new Error(`ledger.csv, строка ${n + 2}: kind — video или reel, а не «${entry.kind}»`)
    return entry
  })
}

/** Чем озвучен урок: единственная папка в voice/ с voice.json. Их несколько — пусть скажет человек. */
async function detectVoice(dir: string): Promise<string | null> {
  let names: string[]
  try {
    names = await readdir(join(dir, 'voice'))
  } catch {
    return null
  }
  const found: string[] = []
  for (const name of names) {
    try {
      await readFile(join(dir, 'voice', name, 'voice.json'))
      found.push(name)
    } catch {
      // cache/ и прочее без voice.json — не озвучка
    }
  }
  return found.length === 1 ? found[0]! : null
}

/** Слова, которые кадр от art рисует на экране. Файл картинки, промпт и seed зритель не видит — их не берём. */
function shownArtText(value: unknown): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(shownArtText).join('\n')
  if (value === null || typeof value !== 'object') return ''
  return Object.entries(value)
    .filter(([key]) => !['kind', 'tone', 'file', 'prompt', 'seed'].includes(key))
    .map(([, v]) => shownArtText(v))
    .join('\n')
}

/** Всё, что увидит или прочтёт зритель: из манифеста, плана кадра и метаданных файла. */
function publicTexts(manifest: LessonManifest, props: FilmProps, tags: Record<string, string>): Text[] {
  const texts: Text[] = [
    { where: 'название', text: props.title },
    { where: 'варианты названия', text: manifest.header.titles.join('\n') },
    { where: 'описание', text: manifest.header.description },
  ]
  if (props.overlay !== null) texts.push({ where: 'подпись рилса', text: props.overlay })
  for (const scene of props.scenes) {
    const s = manifest.scenes.find((m) => m.number === scene.number)
    texts.push({ where: `сцена ${scene.number}, заголовок`, text: scene.title })
    texts.push({ where: `сцена ${scene.number}, описание иллюстрации`, text: scene.illustration })
    texts.push({ where: `сцена ${scene.number}, кадр`, text: shownArtText(scene.art) })
    texts.push({ where: `сцена ${scene.number}, субтитры`, text: scene.captions.map((c) => c.text).join(' ') })
    scene.code.forEach((block, i) => texts.push({ where: `сцена ${scene.number}, код ${i + 1}`, text: block.text }))
    if (s) texts.push({ where: `сцена ${scene.number}, диктор`, text: s.narration })
  }
  for (const [key, value] of Object.entries(tags)) texts.push({ where: `метаданные ${key}`, text: value })
  return texts
}

/** Проверить все готовые файлы урока. Файл без плана и план без файла — тоже находка, а не молчание. */
export async function checkLesson(request: CheckRequest): Promise<FileReport[]> {
  const { dir } = request
  const manifest: LessonManifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
  const narration = new Map(voiceLines(manifest).map((line) => [line.id, line.text]))
  const voice = request.voice ?? (await detectVoice(dir))
  const films = (await readdir(join(dir, 'film'))).filter((f) => f.endsWith('.json')).sort()
  const outs = new Set((await readdir(join(dir, 'out')).catch(() => [] as string[])).filter((f) => f.endsWith('.mp4')))

  const reports: FileReport[] = []
  for (const filmFile of films) {
    const name = filmFile.slice(0, -'.json'.length)
    const file = join(dir, 'out', `${name}.mp4`)
    const kind = name.includes('-reel-') ? 'reel' : 'video'
    outs.delete(`${name}.mp4`)
    const props: FilmProps = JSON.parse(await readFile(join(dir, 'film', filmFile), 'utf8'))
    const findings: Finding[] = []
    let media
    try {
      media = await probeMedia(file)
    } catch (error) {
      reports.push({ file, name, kind, findings: [{ check: 'файл', verdict: 'fail', detail: `не отрендерен или не читается: ${(error as Error).message}` }] })
      continue
    }
    findings.push(...checkFormat(media, props))
    const audio = media.audioCodec === null ? null : await probeAudio(file, media.seconds)
    findings.push(...checkAudio(media, audio, props))
    findings.push(...checkTempo(props))
    findings.push(...checkCaptions(props, narration))
    // Стоп-кадр в середине речи сцены: субтитр уже на экране, карточка и код проявились.
    const probes: MarginProbe[] = []
    for (const span of sceneSpans(props)) {
      probes.push(await probeMargins(file, props.profile, span.scene, Math.min((span.start + span.end) / 2, media.seconds - 0.1)))
    }
    findings.push(...checkSafeZone(probes))
    // Поля кадра мерит mp4, а обрезку внутри кадра — только раскладка: обрезанная коробкой подпись в пикселях
    // выглядит ровным краем. Стоп-кадры снимаются с того же плана и той же папкой озвучки, что у рендера.
    // Без озвучки нет и папки public для рендера (неизвестно, какую взять) — раскладку смотреть глазами.
    if (request.layout === null) findings.push(...checkLayout(null))
    else if (request.layout !== undefined && voice === null) findings.push(...checkLayout(null, 'не понять, чем озвучено: укажите --voice'))
    else if (request.layout !== undefined && voice !== null) findings.push(...checkLayout(await request.layout(props, join(dir, 'voice', voice), name)))
    findings.push(...checkPlaceholder(props))
    findings.push(...findPersonal(publicTexts(manifest, props, media.tags), request.personalWords))
    findings.push(...checkAiLabel(voice))
    findings.push(...checkSchedule(kind, props.title, request.date, request.ledger))
    if (kind === 'video' && manifest.scenes.length) {
      findings.push(...checkTemplate(manifest.scenes[0]!.title, manifest.scenes.at(-1)!.title))
    }
    reports.push({ file, name, kind, findings })
  }
  for (const stray of outs) {
    reports.push({ file: join(dir, 'out', stray), name: stray, kind: 'video', findings: [{ check: 'файл', verdict: 'fail', detail: 'нет film/*.json: неизвестно, что это за рендер' }] })
  }
  if (!reports.length) throw new Error(`${dir}: в film/ нет ни одного плана — сначала npm run video`)
  return reports
}
