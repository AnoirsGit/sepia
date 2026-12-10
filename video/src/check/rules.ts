// Правила перед публикацией: чистые функции «измеренное → вердикт». Файлов и программ здесь нет — их собирает
// check.ts, — поэтому каждое правило проверяется тестом на числах, без ролика.
// Пороги — в одном месте, у каждого — откуда он. Поправить порог после первых публикаций — правка здесь.
import type { AudioFacts, FilmProps, Finding, LedgerEntry, MarginProbe, MediaFacts } from '../contract.ts'
import { isBrick, sceneBricks } from '../film/bricks.ts'
import { brickCodeWidth, CODE_GUTTER_PAD, filmCodeBox, filmCodeColumn, fitCode, phonePoints, PHONE, readableFloor } from '../film/codefit.ts'

export const RULES = {
  /**
   * Громкость, LUFS. YouTube, Instagram и TikTok приглушают громкие ролики примерно к −14 и тихие не поднимают;
   * подкасты и голос — −16. Официально площадки чисел не публикуют, это общая практика сведения. Тише −20 — голос
   * в телефоне без наушников не разобрать.
   */
  lufsGood: [-16, -13] as const,
  lufsTooQuiet: -20,
  /** Истинный пик выше −1 dBTP после перекодирования площадкой хрипит. */
  truePeakMax: -1,
  /** Доля речи сцены, занятая тишиной, после которой сцена считается немой. */
  silentShare: 0.8,
  /** Темп диктора, слов в минуту: 100–140 (план E1 §2.2); бот читает 128, живая цель — 110–145 (O1). */
  wordsPerMinute: [100, 140] as const,
  /** Пятно в полях за безопасной зоной больше стольких пикселей — текст или рамка вылезли под кнопки площадки. */
  strayPixels: 100,
  /** Длина файла может разойтись с планом на стольких секундах: кодек добивает последний кадр и звук. */
  durationSlack: 0.5,
  /** Сходство названия с прошлыми, доля общих слов (Дайс): не больше 50 % (лист A3, пункт 6). */
  titleSimilarityMax: 0.5,
  /** С каким числом прошлых публикаций сравнивать название (лист A3: «с пятью прошлыми»). */
  titleHistory: 5,
  /** Длинный ролик — не чаще одного в неделю (лист A3, пункт 8). */
  longEveryDays: 7,
} as const

const ok = (check: string, detail: string): Finding => ({ check, verdict: 'ok', detail })
const warn = (check: string, detail: string): Finding => ({ check, verdict: 'warn', detail })
const fail = (check: string, detail: string): Finding => ({ check, verdict: 'fail', detail })

/** Где в файле звучит каждая сцена: начало сцены и конец речи в секундах (пауза после речи не в счёт). */
export function sceneSpans(props: FilmProps): { scene: number; start: number; end: number; words: number }[] {
  const { fps } = props.profile
  let frame = 0
  return props.scenes.map((scene) => {
    const start = frame / fps
    frame += scene.durationInFrames
    const speech = scene.captions.length ? scene.captions.at(-1)!.to : 0
    const words = scene.captions.reduce((sum, cue) => sum + cue.text.split(/\s+/).filter(Boolean).length, 0)
    return { scene: scene.number, start, end: start + speech / fps, words }
  })
}

/** Размер, частота, кодеки и длина — те, что обещает профиль и план; длина — в пределе площадки. */
export function checkFormat(media: MediaFacts, props: FilmProps): Finding[] {
  const { profile } = props
  const out: Finding[] = []
  const planned = props.scenes.reduce((sum, s) => sum + s.durationInFrames, 0) / profile.fps
  const size = `${media.width}×${media.height}, ${media.fps.toFixed(2).replace(/\.00$/, '')} к/с`
  if (media.width !== profile.width || media.height !== profile.height || Math.abs(media.fps - profile.fps) > 0.01) {
    out.push(fail('формат', `${size}, а профиль «${profile.id}» — ${profile.width}×${profile.height}, ${profile.fps} к/с`))
  } else out.push(ok('формат', `${size} — как в профиле «${profile.id}»`))

  // yuvj420p — тот же 4:2:0 в полном диапазоне яркости: так пишет Remotion; на площадке не проверялось.
  if (media.videoCodec !== 'h264' || !['yuv420p', 'yuvj420p'].includes(media.pixelFormat)) {
    out.push(warn('кодек', `${media.videoCodec}/${media.pixelFormat}: площадки и телефоны надёжно берут h264/yuv420p`))
  }
  if (Math.abs(media.seconds - planned) > RULES.durationSlack) {
    out.push(fail('длина', `${media.seconds.toFixed(1)} с, а по плану ${planned.toFixed(1)} с: рендер не тот, что в film/*.json`))
  } else if (profile.maxSeconds !== null && media.seconds > profile.maxSeconds) {
    out.push(fail('длина', `${media.seconds.toFixed(1)} с — больше предела «${profile.id}» в ${profile.maxSeconds} с`))
  } else {
    out.push(ok('длина', `${media.seconds.toFixed(1)} с${profile.maxSeconds !== null ? ` из ${profile.maxSeconds} допустимых` : ''}`))
  }
  return out
}

/** Звук есть, сцены не немые, громкость в коридоре площадок, пик не хрипит. */
export function checkAudio(media: MediaFacts, audio: AudioFacts | null, props: FilmProps): Finding[] {
  if (media.audioCodec === null || audio === null) return [fail('звук', 'в файле нет звуковой дорожки')]
  const out: Finding[] = []
  // Немая сцена: тишина покрывает почти всю её речь. Озвучка тишиной даёт немыми все сцены — так и должно ловиться.
  const silent = sceneSpans(props)
    .filter((span) => span.end > span.start)
    .filter((span) => {
      const covered = audio.silences.reduce((sum, s) => sum + Math.max(0, Math.min(s.end, span.end) - Math.max(s.start, span.start)), 0)
      return covered / (span.end - span.start) >= RULES.silentShare
    })
    .map((span) => span.scene)
  if (silent.length === props.scenes.length) out.push(fail('тишина', 'немые все сцены: в ролике нет голоса'))
  else if (silent.length) out.push(fail('тишина', `немые сцены: ${silent.join(', ')}`))
  else out.push(ok('тишина', 'в каждой сцене звучит голос'))

  const { lufs, truePeak } = audio
  const [low, high] = RULES.lufsGood
  if (lufs === null || lufs < RULES.lufsTooQuiet) {
    out.push(fail('громкость', `${lufs === null ? 'не измерена' : `${lufs} LUFS`}: тише ${RULES.lufsTooQuiet}, голос не разобрать`))
  } else if (lufs < low || lufs > high) {
    out.push(warn('громкость', `${lufs} LUFS, цель — от ${low} до ${high}: выровнять (ffmpeg loudnorm) и перерендерить`))
  } else out.push(ok('громкость', `${lufs} LUFS`))
  if (truePeak !== null && truePeak > RULES.truePeakMax) {
    out.push(warn('пик', `${truePeak} dBTP — выше ${RULES.truePeakMax}: после перекодирования площадкой может хрипеть`))
  }
  return out
}

/**
 * Темп по субтитрам: слов в сцене ÷ время речи. Субтитры — это текст диктора, а их время — длина звука, поэтому
 * темп меряется и для записи. Приближение: тишина в начале и конце записи считается речью.
 */
export function checkTempo(props: FilmProps): Finding[] {
  const spans = sceneSpans(props).filter((s) => s.end > s.start)
  const wpm = (words: number, seconds: number) => Math.round((words * 60) / seconds)
  const [low, high] = RULES.wordsPerMinute
  const words = spans.reduce((sum, s) => sum + s.words, 0)
  const seconds = spans.reduce((sum, s) => sum + (s.end - s.start), 0)
  if (seconds === 0) return [fail('темп', 'речи нет')]
  const total = wpm(words, seconds)
  const off = spans.filter((s) => {
    const v = wpm(s.words, s.end - s.start)
    return v < low || v > high
  })
  const out: Finding[] = []
  if (total < low || total > high) out.push(fail('темп', `слов в минуту по ролику — ${total}, нужно ${low}–${high}`))
  else out.push(ok('темп', `слов в минуту — ${total}`))
  if (off.length) {
    out.push(warn('темп сцен', off.map((s) => `сцена ${s.scene}: ${wpm(s.words, s.end - s.start)}`).join('; ') + ` (нужно ${low}–${high})`))
  }
  return out
}

/** Поля за безопасной зоной чистые на стоп-кадре каждой сцены. */
export function checkSafeZone(probes: MarginProbe[]): Finding[] {
  const bad = probes.filter((p) => Object.values(p.stray).some((n) => n > RULES.strayPixels))
  if (!bad.length) return [ok('безопасная зона', `поля чистые на ${probes.length} стоп-кадрах`)]
  const sides = { top: 'сверху', right: 'справа', bottom: 'снизу', left: 'слева' } as const
  const where = bad.map((p) => {
    const s = (Object.keys(sides) as (keyof typeof sides)[]).filter((k) => p.stray[k] > RULES.strayPixels).map((k) => sides[k])
    return `сцена ${p.scene} (${p.second.toFixed(1)} с): ${s.join(', ')}`
  })
  return [fail('безопасная зона', `в полях под кнопками площадки есть изображение — ${where.join('; ')}`)]
}

/**
 * Субтитры на месте: у каждой сцены со звуком есть показы, они идут без дыр от нуля, и их слова — ровно текст
 * реплики, которая звучит. `narration` — текст реплики по id файла звука.
 */
export function checkCaptions(props: FilmProps, narration: Map<string, string>): Finding[] {
  const problems: string[] = []
  for (const scene of props.scenes) {
    if (scene.audio === null) continue
    if (!scene.captions.length) {
      problems.push(`сцена ${scene.number}: субтитров нет`)
      continue
    }
    let at = 0
    for (const cue of scene.captions) {
      if (cue.from !== at || cue.to <= cue.from) problems.push(`сцена ${scene.number}: дыра или нахлёст на кадре ${cue.from}`)
      at = cue.to
    }
    const said = narration.get(scene.audio.replace(/\.wav$/, ''))
    const shown = scene.captions.map((c) => c.text).join(' ')
    const words = (text: string) => text.replaceAll('`', '').split(/\s+/).filter(Boolean).join(' ')
    if (said === undefined) problems.push(`сцена ${scene.number}: реплики ${scene.audio} нет в манифесте`)
    else if (words(said) !== words(shown)) problems.push(`сцена ${scene.number}: субтитры расходятся с текстом диктора`)
  }
  return problems.length ? [fail('субтитры', problems.join('; '))] : [ok('субтитры', `есть во всех ${props.scenes.length} сценах, слово в слово`)]
}

/**
 * Кадр для публикации: на месте иллюстрации должен быть рисунок (E1 §1). Карточки-черновика больше нет — её место
 * заняли кадр от art (src/art/) и кирпичи (src/film/bricks.ts). Стоп — сцена с описанием, где не нарисовано ничего:
 * ни бита, ни кирпича. Посмотреть глазами — сцена, где кадр лишь ключевые слова (так выглядит вывод из описания).
 */
export function checkPlaceholder(props: FilmProps): Finding[] {
  const drawn = (s: FilmProps['scenes'][number]) => s.art.length > 0 || s.code.some(isBrick)
  const wanted = props.scenes.filter((s) => s.illustration.trim() !== '')
  const empty = wanted.filter((s) => !drawn(s)).map((s) => s.number)
  if (empty.length) return [fail('заглушка', `рисунка нет при описании иллюстрации: сцены ${empty.join(', ')}`)]
  // Сцена с кирпичом рисует кирпич, а не art (Film.tsx): выведенные из её описания слова в кадр не попадают.
  const termsOnly = wanted
    .filter((s) => !s.code.some(isBrick) && s.art.length > 0 && s.art.every((a) => a.kind === 'terms'))
    .map((s) => s.number)
  if (termsOnly.length) return [warn('заглушка', `кадр — только ключевые слова из описания: сцены ${termsOnly.join(', ')}; лучше раскадровка art.json`)]
  return [ok('заглушка', 'в каждой сцене с описанием есть кадр или кирпич')]
}

/**
 * Кегль кода в кадре. Тот же расчёт, что рисует кадр (src/film/codefit.ts), по ширине окна кода из профиля: тело
 * кадра — ширина без полей безопасной зоны; в 16:9 со схемой — половина, если код в неё влезает. Длинную строку
 * кадр переносит и кегль не мельчит, а таблицу ужимает — она и бывает ниже порога. Порог — 11 pt на экране
 * телефона (`PHONE` в codefit.ts): около 30 px при 1080 по короткой стороне. Высота окна в расчёт не входит: по
 * высоте код не мельчает, а прокручивается или затухает внизу.
 */
export function checkCodeSize(props: FilmProps): Finding[] {
  const { width, height, safe } = props.profile
  const u = Math.min(width, height) / 100
  const wide = width > height
  const body = width - safe.left - safe.right
  const small: string[] = []
  const wrapped: number[] = []
  for (const scene of props.scenes) {
    const bricks = sceneBricks(scene.code)
    const fits = bricks.length
      ? bricks.flatMap((b) => (b.kind === 'код' ? [fitCode(b.lines, { width: brickCodeWidth(body, bricks.length, u, wide), height: Infinity, u, wide, digits: String(b.lines.length).length + 1, pad: CODE_GUTTER_PAD * u })] : []))
      : (() => {
          const blocks = scene.code.map((b) => b.text.split('\n'))
          const column = filmCodeColumn(blocks, body, u, wide, scene.art.length > 0)
          return blocks.map((lines) => fitCode(lines, filmCodeBox(column.width, Infinity, u, wide)))
        })()
    if (!fits.length) continue
    const worst = fits.reduce((a, b) => (b.size < a.size ? b : a))
    if (!worst.readable) small.push(`сцена ${scene.number}: ${Math.round(worst.size)} px ≈ ${phonePoints(worst.size, u).toFixed(1).replace('.', ',').replace(',0', '')} pt`)
    if (fits.some((f) => f.mode === 'wrap')) wrapped.push(scene.number)
  }
  const floor = `${Math.round(readableFloor(u))} px (${PHONE.minPt} pt на телефоне)`
  const note = wrapped.length ? `; перенос: сцена ${wrapped.join(', ')} — посмотреть стоп-кадр` : ''
  if (small.length) {
    return [warn('кегль кода', `мельче порога ${floor}: ${small.join('; ')} — таблица шире кадра: сократите столбцы или разбейте${note}`)]
  }
  return [ok('кегль кода', `не мельче ${floor}${note}`)]
}

/**
 * Пометка ИИ — по правилу ветки «живой голос, анимация из кода» (лист A3, пункт 2): своему голосу и анимации
 * метка не нужна, а пометка «на всякий случай» — неправда в обратную сторону. Синтетический голос — стоп:
 * этот ролик не по этой ветке, его лист — другой.
 */
export function checkAiLabel(provider: string | null): Finding[] {
  if (provider === 'recording') return [ok('пометка ИИ', 'живой голос и анимация из кода: на площадке ставить «Нет»')]
  if (provider === 'silence') return [fail('пометка ИИ', 'озвучка — тишина: голоса нет, решать про пометку не о чем')]
  if (provider === null) return [warn('пометка ИИ', 'не понять, чем озвучено: укажите --voice')]
  return [fail('пометка ИИ', `голос синтезирован (${provider}): ролик не по ветке «живой голос» — нужна пометка «Да» и другой лист`)]
}

/** Слова названия для сравнения: строчные, без знаков, обрезанные до пяти букв — грубая основа для русских окончаний. */
export function titleWords(title: string): Set<string> {
  return new Set(
    title
      .toLowerCase()
      .replaceAll('ё', 'е')
      .split(/[^\p{L}\p{N}]+/u)
      .filter((w) => w.length > 2)
      .map((w) => w.slice(0, 5)),
  )
}

/** Сходство по Дайсу: 2·общих / (слов в одном + в другом). 1 — те же слова, 0 — ни одного общего. */
export function titleSimilarity(a: string, b: string): number {
  const x = titleWords(a)
  const y = titleWords(b)
  if (!x.size || !y.size) return 0
  let common = 0
  for (const w of x) if (y.has(w)) common++
  return (2 * common) / (x.size + y.size)
}

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000)

/**
 * Темп выкладки и похожесть названия по истории публикаций (лист A3, пункты 6 и 8): в день выхода больше ничего
 * не выходит, длинный — не чаще раза в неделю, название не похоже на пять прошлых. Истории нет — не проверено.
 */
export function checkSchedule(kind: 'video' | 'reel', title: string, date: string, ledger: LedgerEntry[] | null): Finding[] {
  if (ledger === null) return [warn('история', 'ledger.csv нет: темп выкладки и похожесть названия не проверены')]
  const out: Finding[] = []
  const day = dayNumber(date)
  const sameDay = ledger.filter((e) => e.date === date)
  if (sameDay.length) out.push(fail('темп выкладки', `${date} уже выходит «${sameDay[0]!.title}»: не больше одной публикации в день`))
  if (kind === 'video') {
    const near = ledger.filter((e) => e.kind === 'video' && Math.abs(dayNumber(e.date) - day) < RULES.longEveryDays)
    if (near.length) out.push(fail('темп выкладки', `длинный «${near[0]!.title}» выходит ${near[0]!.date}: длинный не чаще раза в ${RULES.longEveryDays} дней`))
  }
  if (!out.length) out.push(ok('темп выкладки', `${date}: в этот день и рядом ничего не мешает`))

  const recent = [...ledger].filter((e) => dayNumber(e.date) <= day).sort((a, b) => b.date.localeCompare(a.date)).slice(0, RULES.titleHistory)
  const similar = recent
    .map((e) => ({ e, s: titleSimilarity(title, e.title) }))
    .filter(({ s }) => s > RULES.titleSimilarityMax)
  if (similar.length) {
    out.push(fail('название', similar.map(({ e, s }) => `«${e.title}» (${e.date}) — ${Math.round(s * 100)} %`).join('; ') + ` похожи больше чем на ${RULES.titleSimilarityMax * 100} %`))
  } else out.push(ok('название', `«${title}» не похоже на ${recent.length} прошлых`))
  return out
}

/**
 * Шаблонность хода (D1 §8): первая сцена «Зацепка: …» и последняя «Итог и задание» во всех уроках одинаковы —
 * повод переписать вход и выход. Только предупреждение: решает владелец.
 */
export function checkTemplate(firstTitle: string, lastTitle: string): Finding[] {
  const out: Finding[] = []
  // Не `\b`: в JS он знает только латиницу, и после кириллицы граница слова не находится.
  if (/^Зацепка(?:[:\s]|$)/.test(firstTitle)) out.push(warn('шаблон хода', `первая сцена «${firstTitle}»: назвать по содержанию, не «Зацепка: …»`))
  if (/^Итог и задание$/.test(lastTitle.trim())) out.push(warn('шаблон хода', 'последняя сцена «Итог и задание»: выход по построению, а не одинаковый'))
  return out
}
