// Кирпичи-сцены в кадре: схема, сравнение, шаги, итог, вопрос, код. Образцы — шаблоны lantern
// (video/src/templates), переписанные под Film sepia: размеры от коробки тела кадра и единицы `u`, движение только от
// номера кадра, шаги — по голосу или на своих словах (src/film/timing.ts). Разбор содержимого — src/film/scenes.ts.
//
// Правило владельца — «чтобы всё было понятно»: крупно, контрастно, по одному элементу. Поэтому у каждого кирпича
// новый элемент появляется один, последний появившийся отмечен акцентом, а прошлые остаются, но спокойнее.
import { useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion'
import type { BrickItem, CodeBrick, CompareBrick, DiagramBrick, FrameLabels, QuizBrick, StepsBrick, SummaryBrick } from '../contract.ts'
import { EDGE_FONT, layoutDiagram } from '../film/diagram.ts'
import { countLines, currentStep, defaultWindow, fitText, stepFrames, type SpokenWord, type StepWindow } from '../film/timing.ts'
import { CHAR, CODE_GUTTER_PAD, LINE, LINE_OPACITY, fitCode, panAt } from '../film/codefit.ts'
import { highlightedLines } from './highlight.ts'

// Цвета ролика (Film.tsx) и смысловые: зелёный «так», красный «не так», синий — «другой вариант» в нейтральном
// сравнении, где красный и зелёный соврали бы, что один из вариантов плохой.
const colors = {
  background: '#17161b',
  text: '#f2efe6',
  dim: '#a8a296',
  accent: '#e3b65f',
  accentSoft: 'rgba(227, 182, 95, 0.16)',
  codeStep: 'rgba(227, 182, 95, 0.26)', // полоса шага в коде: заметна и на тёмном экране телефона
  card: '#232129',
  line: '#3a3742',
  code: '#0f0e12',
  good: '#8fc77e',
  goodSoft: 'rgba(143, 199, 126, 0.18)',
  bad: '#e5786a',
  info: '#7fb2f0',
}
const sans = 'sans-serif'
const mono = 'monospace'
const ease = Easing.bezier(0.16, 1, 0.3, 1)

/** Что получает каждый кирпич от тела кадра. */
export interface SceneBrickProps {
  frames: number // сколько кадров звучит голос
  spoken: SpokenWord[] // звучащие слова с кадрами; пусто — меток слов нет
  illustration: string
  labels: FrameLabels
  u: number
  wide: boolean
}

/** 0..1 — элемент проявляется с кадра `at` за `len` кадров. */
function useAppear(at: number, len = 12) {
  const frame = useCurrentFrame()
  return interpolate(frame, [at, at + len], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease })
}

/** Появление с лёгким подъёмом: глаз замечает новый элемент, а кадр не прыгает — место занято с начала. */
function Reveal({ at, u, style, children }: { at: number; u: number; style?: CSSProperties; children: ReactNode }) {
  const p = useAppear(at)
  return <div style={{ opacity: p, transform: `translateY(${(1 - p) * u * 2}px)`, ...style }}>{children}</div>
}

/**
 * Коробка кирпича и её размер в пикселях. Кирпич занимает остаток тела кадра, размер заранее не известен: меряем
 * после отрисовки (useLayoutEffect успевает до снимка кадра, как CodeColumn в Film.tsx) и рисуем уже под размер.
 */
function useBox() {
  const ref = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (el === null) return
    if (size === null || size.w !== el.clientWidth || size.h !== el.clientHeight) setSize({ w: el.clientWidth, h: el.clientHeight })
  })
  return [ref, size] as const
}

function Box({ children, center = true }: { children: (w: number, h: number) => ReactNode; center?: boolean }) {
  const [ref, size] = useBox()
  return (
    <div ref={ref} style={{ flex: '1 1 0', minWidth: 0, minHeight: 0, position: 'relative', overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: center ? 'center' : 'flex-start', fontFamily: sans, color: colors.text }}>
      {size !== null && size.w > 0 && size.h > 0 ? children(size.w, size.h) : null}
    </div>
  )
}

/** Кадры появления пунктов: по голосу или на `@слово`. */
function useStarts(items: { word: string | null }[], frames: number, spoken: SpokenWord[], window?: StepWindow) {
  const { fps } = useVideoConfig()
  return stepFrames(items.map((i) => i.word), window ?? defaultWindow(frames, fps), spoken)
}

/** Надпись над кирпичом: «Итог», «Проверь себя». */
function Kicker({ text, u, right }: { text: string; u: number; right?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, marginBottom: u * 1.6 }}>
      <div style={{ color: colors.accent, fontSize: u * 3, fontWeight: 700, letterSpacing: u * 0.3, textTransform: 'uppercase' }}>{text}</div>
      {right}
    </div>
  )
}

// ───────────────────────────── шаги и итог ─────────────────────────────

/** Список по одному: у шагов — номер в круге, у итога — полоса акцента слева. */
function ListBrick({ items, numbered, title, p }: { items: BrickItem[]; numbered: boolean; title: string | null; p: SceneBrickProps }) {
  const frame = useCurrentFrame()
  const starts = useStarts(items, p.frames, p.spoken)
  const current = currentStep(starts, frame)
  const { u, wide } = p
  return (
    <Box>
      {(w, h) => {
        const kickerH = title === null ? 0 : u * 6
        const gap = u * 1.6
        const rowH = Math.min((h - kickerH - gap * (items.length - 1)) / items.length, u * (wide ? 17 : 22))
        const circle = numbered ? Math.min(rowH * 0.7, u * 9) : u * 1
        const padX = u * 2.4
        const textW = w - circle - padX * 2 - u * 2.4
        const size = Math.min(...items.map((item) => fitText(item.text, textW, rowH - u * 2, u * (wide ? 6.2 : 6.6), u * 3.2, 1.15)))
        return (
          <>
            {title !== null ? <Kicker text={title} u={u} /> : null}
            <div style={{ display: 'flex', flexDirection: 'column', gap }}>
              {items.map((item, i) => {
                const now = i === current
                return (
                  <Reveal key={i} at={starts[i]} u={u}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: u * 2.4, minHeight: rowH, padding: `${u * 0.8}px ${padX}px`, boxSizing: 'border-box', borderRadius: u * 2, background: now ? colors.accentSoft : colors.card, border: `${u * 0.25}px solid ${now ? colors.accent : colors.line}`, borderLeft: numbered ? undefined : `${u}px solid ${colors.accent}` }}>
                      {numbered ? (
                        <div style={{ width: circle, height: circle, borderRadius: '50%', flexShrink: 0, background: now ? colors.accent : colors.accentSoft, color: now ? colors.background : colors.accent, fontSize: circle * 0.55, fontWeight: 800, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                          {i + 1}
                        </div>
                      ) : null}
                      <div style={{ fontSize: size, fontWeight: 650, lineHeight: 1.15, color: now || current < i ? colors.text : '#d9d4c8' }}>{item.text}</div>
                    </div>
                  </Reveal>
                )
              })}
            </div>
          </>
        )
      }}
    </Box>
  )
}

export const StepsView = ({ brick, p }: { brick: StepsBrick; p: SceneBrickProps }) => <ListBrick items={brick.items} numbered title={null} p={p} />
export const SummaryView = ({ brick, p }: { brick: SummaryBrick; p: SceneBrickProps }) => <ListBrick items={brick.items} numbered={false} title={brick.title ?? p.labels.summary} p={p} />

// ───────────────────────────── сравнение ─────────────────────────────

export function CompareView({ brick, p }: { brick: CompareBrick; p: SceneBrickProps }) {
  const frame = useCurrentFrame()
  const all = [...brick.left.items, ...brick.right.items]
  // Порядок появления: сначала левый столбец целиком, потом правый — «как было» и «как стало» читаются по очереди.
  const starts = useStarts(all, p.frames, p.spoken)
  const current = currentStep(starts, frame)
  const { u, wide } = p
  const left = brick.verdict ? { color: colors.bad, mark: '✕' } : { color: colors.info, mark: '•' }
  const right = brick.verdict ? { color: colors.good, mark: '✓' } : { color: colors.accent, mark: '•' }
  return (
    <Box>
      {(w, h) => {
        const gap = u * (wide ? 3 : 2)
        const colW = wide ? (w - gap) / 2 : w
        const colH = wide ? h : (h - gap) / 2
        const padX = u * 2.6
        const markW = u * 5
        const textW = colW - padX * 2 - markW
        const titleFit = Math.min(...[brick.left.title, brick.right.title].map((t) => fitText(t, colW - padX * 2, u * 6.2 * 2 * 1.1, u * 6.2, u * 3.6, 1.1, 0.62)))
        // Главное в столбце — пункты, а не заголовок: заголовок не крупнее пункта больше чем на четверть, и место
        // ужимается сначала за его счёт.
        const titleFor = (size: number) => Math.min(titleFit, size * 1.25)
        const height = (size: number, side: CompareBrick['left']) =>
          u * 6 + countLines(side.title, colW - padX * 2, titleFor(size), 0.62) * titleFor(size) * 1.1 + side.items.reduce((sum, item) => sum + countLines(item.text, textW, size) * size * 1.15 + size * 0.5, 0)
        let size = Math.min(...all.map((item) => fitText(item.text, textW, u * 5.6 * 2 * 1.15, u * 5.6, u * 3, 1.15)))
        while (size > u * 3 && Math.max(height(size, brick.left), height(size, brick.right)) > colH) size -= u * 0.2
        const titleSize = titleFor(size)
        const column = (side: CompareBrick['left'], look: { color: string; mark: string }, base: number) => (
          <div style={{ width: colW, maxHeight: colH, boxSizing: 'border-box', borderRadius: u * 2.4, background: colors.card, border: `${u * 0.2}px solid ${colors.line}`, borderTop: `${u * 0.9}px solid ${look.color}`, padding: `${u * 2.4}px ${padX}px`, overflow: 'hidden' }}>
            <Reveal at={2} u={u}>
              <div style={{ fontSize: titleSize, fontWeight: 800, color: look.color, lineHeight: 1.1, marginBottom: u * 1.8 }}>{side.title}</div>
            </Reveal>
            <div style={{ display: 'flex', flexDirection: 'column', gap: size * 0.5 }}>
              {side.items.map((item, i) => {
                const now = base + i === current
                return (
                  <Reveal key={i} at={starts[base + i]} u={u}>
                    <div style={{ display: 'flex', fontSize: size, lineHeight: 1.15, fontWeight: now ? 700 : 500, color: colors.text, background: now ? colors.accentSoft : 'transparent', borderRadius: u, margin: `0 ${-u}px`, padding: `0 ${u}px` }}>
                      <span style={{ color: look.color, width: markW, minWidth: markW, flexShrink: 0, fontWeight: 800 }}>{look.mark}</span>
                      <span>{item.text}</span>
                    </div>
                  </Reveal>
                )
              })}
            </div>
          </div>
        )
        return (
          <div style={{ display: 'flex', flexDirection: wide ? 'row' : 'column', gap, alignItems: wide ? 'stretch' : 'center', justifyContent: 'center' }}>
            {column(brick.left, left, 0)}
            {column(brick.right, right, brick.left.items.length)}
          </div>
        )
      }}
    </Box>
  )
}

// ───────────────────────────── вопрос ─────────────────────────────

const LETTERS = 'АБВГ'

export function QuizView({ brick, p }: { brick: QuizBrick; p: SceneBrickProps }) {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const { u, wide } = p
  // Варианты появляются, пока звучит голос (на 70 % — чтобы последний успели прочесть до паузы); после голоса —
  // пауза с обратным отсчётом, затем верный вариант зеленеет, остальные гаснут.
  const window = { from: Math.round(0.6 * fps), to: Math.max(Math.round(0.6 * fps), Math.floor(p.frames * 0.7)) }
  const starts = useStarts(brick.options, p.frames, p.spoken, window)
  const pauseFrom = p.frames
  const solveAt = p.frames + Math.round(brick.pause * fps)
  const solve = interpolate(frame, [solveAt, solveAt + 12], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease })
  const counting = frame >= pauseFrom && frame < solveAt
  const left = Math.ceil((solveAt - frame) / fps)
  const timer = counting ? (
    <div style={{ display: 'flex', alignItems: 'center', gap: u * 1.2 }}>
      <div style={{ width: u * 7, height: u * 7, borderRadius: '50%', border: `${u * 0.5}px solid ${colors.accent}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: u * 4, fontWeight: 800, color: colors.accent, fontVariantNumeric: 'tabular-nums' }}>{left}</div>
    </div>
  ) : null
  return (
    <Box>
      {(w, h) => {
        const kickerH = u * 8.6
        const qSize = fitText(brick.question, w, h * (wide ? 0.3 : 0.28), u * (wide ? 6.4 : 6.8), u * 3.8, 1.15)
        const qH = countLines(brick.question, w, qSize) * qSize * 1.15 + u * 3
        const gap = u * 1.4
        const optH = Math.min((h - kickerH - qH - gap * (brick.options.length - 1)) / brick.options.length, u * (wide ? 13 : 16))
        const circle = Math.min(optH * 0.62, u * 7)
        const oSize = Math.min(...brick.options.map((o) => fitText(o.text, w - circle - u * 8, optH - u * 1.6, u * 5.2, u * 3, 1.12)))
        // Полоса отсчёта: тает за паузу — видно, сколько ещё думать, даже без цифры.
        const bar = counting ? interpolate(frame, [pauseFrom, solveAt], [1, 0], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) : 0
        return (
          <>
            <Kicker text={p.labels.quiz} u={u} right={timer} />
            <Reveal at={4} u={u}>
              <div style={{ fontSize: qSize, fontWeight: 800, lineHeight: 1.15, marginBottom: u * 1.4 }}>{brick.question}</div>
              <div style={{ height: u * 0.6, borderRadius: u, background: colors.accent, width: `${bar * 100}%`, marginBottom: u * 1 }} />
            </Reveal>
            <div style={{ display: 'flex', flexDirection: 'column', gap }}>
              {brick.options.map((option, i) => {
                const ok = i === brick.answer
                const color = ok && solve > 0 ? colors.good : colors.dim
                return (
                  <Reveal key={i} at={starts[i]} u={u}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: u * 2.4, minHeight: optH, padding: `${u * 0.6}px ${u * 2.4}px`, boxSizing: 'border-box', borderRadius: u * 2, background: ok && solve > 0 ? colors.goodSoft : colors.card, border: `${u * 0.3}px solid ${ok && solve > 0 ? colors.good : colors.line}`, opacity: ok ? 1 : 1 - 0.6 * solve }}>
                      <div style={{ width: circle, height: circle, borderRadius: '50%', flexShrink: 0, border: `${u * 0.3}px solid ${color}`, color, display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 800, fontSize: circle * 0.5 }}>
                        {ok && solve > 0.5 ? '✓' : (LETTERS[i] ?? String(i + 1))}
                      </div>
                      <div style={{ fontSize: oSize, lineHeight: 1.12, fontWeight: 650 }}>{option.text}</div>
                    </div>
                  </Reveal>
                )
              })}
            </div>
          </>
        )
      }}
    </Box>
  )
}

// ───────────────────────────── код ─────────────────────────────

/**
 * Код крупно, по шагам: строки шага подсвечены полосой акцента, уже показанные — приглушены, ещё не дошедшие —
 * совсем тихие. Кегль не мельче предела для телефона; длинная строка не переносится (перенос ломает номера строк),
 * а уходит за правый край в затухание; не влезло по высоте — окно плавно едет к строкам текущего шага.
 */
export function CodeView({ brick, p }: { brick: CodeBrick; p: SceneBrickProps }) {
  const frame = useCurrentFrame()
  const { u, wide } = p
  const starts = useStarts(brick.steps, p.frames, p.spoken)
  const si = currentStep(starts, frame)
  const cur = si >= 0 ? brick.steps[si] : null
  // Без шагов — подсветка по старому правилу кода: кусок в `…` описания иллюстрации.
  const lit = brick.steps.length === 0 ? highlightedLines(brick.lines.join('\n'), p.illustration).map((i) => i + 1) : []
  // Яркость строки — по месту в рассказе: текущий шаг — во всю силу, пройденное выше — спокойнее, ещё не дошедшее
  // ниже — тише всего, но читается (уровни и их контраст — LINE_OPACITY в codefit.ts, проверены тестом).
  const seenUpTo = si >= 0 ? Math.max(...brick.steps.slice(0, si + 1).map((s) => s.to)) : 0
  const lineOpacity = (n: number) => {
    if (brick.steps.length === 0) return lit.length === 0 || lit.includes(n) ? LINE_OPACITY.current : LINE_OPACITY.seen
    if (cur !== null && n >= cur.from && n <= cur.to) return LINE_OPACITY.current
    return n <= seenUpTo ? LINE_OPACITY.seen : LINE_OPACITY.ahead
  }
  const hasNotes = brick.steps.some((s) => s.note !== null)
  return (
    <Box>
      {(w, h) => {
        const n = brick.lines.length
        // Кегль, перенос и таблица — codefit.ts: по самой длинной строке, не мельче порога телефона; ниже порога —
        // перенос по смыслу, таблица — ужимается и едет вбок. Номер строки — на первом ряду, на продолжении — ↪.
        const noteH = hasNotes ? u * (wide ? 9 : 13) : 0
        const pad = u * 2
        // Над кодом — полоса под подпись языка: иначе подпись ложится на длинную первую строку.
        const langH = brick.lang !== null ? u * 2.2 : 0
        const boxH = h - noteH - pad * 2 - langH - u * 1.5
        const fit = fitCode(brick.lines, { width: w - pad * 2 - u * 0.4, height: boxH, u, wide, digits: String(n).length + 1, pad: CODE_GUTTER_PAD * u })
        const { size, rows } = fit
        const gutter = (String(n).length + 1) * size * CHAR + CODE_GUTTER_PAD * u
        const lh = size * LINE
        // Ряды каждой строки исходника: шаг держит в окне и подсвечивает все ряды своих строк.
        const firstRow = (line: number) => rows.findIndex((r) => r.line === line - 1)
        const lastRow = (line: number) => rows.findLastIndex((r) => r.line === line - 1)
        const total = rows.length
        const visible = Math.max(3, Math.min(total, Math.floor(boxH / lh)))
        const topFor = (step: CodeBrick['steps'][number] | null) => {
          if (step === null || total <= visible) return 0
          const from = firstRow(step.from)
          const to = lastRow(step.to)
          // Ряд над шагом остаётся виден: глаз понимает, откуда код продолжается.
          return Math.max(0, Math.min(total - visible, Math.max(to - visible + 1, from - 2)))
        }
        const scroll = si >= 0 ? interpolate(frame, [starts[si], starts[si] + 14], [topFor(si > 0 ? brick.steps[si - 1] : null), topFor(cur)], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) }) : 0
        const pan = panAt(frame, p.frames, fit.overflowX)
        const scrolled = total > visible
        const fadeTop = scrolled && scroll > 0.05 ? lh * 0.8 : 0
        const fadeBottom = scrolled && scroll < total - visible - 0.05 ? lh * 0.8 : 0
        // Таблица, что шире окна, едет вбок; затухает тот край, за которым ещё есть столбцы.
        const fadeLeft = pan > 1 ? u * 6 : 0
        const fadeRight = pan < fit.overflowX - 1 ? u * 6 : 0
        const masks = [
          scrolled ? `linear-gradient(180deg, transparent 0, #000 ${fadeTop}px, #000 calc(100% - ${fadeBottom}px), transparent 100%)` : null,
          // Слева затухание начинается за номерами строк: они не едут и гаснуть не должны.
          fit.overflowX > 0 ? `linear-gradient(90deg, #000 0, #000 ${gutter}px, ${fadeLeft > 0 ? 'transparent' : '#000'} ${gutter}px, #000 ${gutter + fadeLeft}px, #000 calc(100% - ${fadeRight}px), transparent 100%)` : null,
        ].filter((m): m is string => m !== null)
        const mask = masks.join(', ')
        const noteSize = cur?.note ? fitText(cur.note, w - u * 2, noteH - u * 2, u * (wide ? 5 : 5.6), u * 3.2, 1.15) : 0
        return (
          <>
            <div style={{ borderRadius: u * 2, background: colors.code, border: `${u * 0.2}px solid ${colors.line}`, padding: `${pad + langH}px ${pad}px ${pad}px`, position: 'relative', flexShrink: 0 }}>
              {brick.lang !== null ? <div style={{ position: 'absolute', top: u * 0.6, right: u * 2, fontFamily: mono, fontSize: u * 2, color: colors.dim }}>{brick.lang}</div> : null}
              <div style={{ height: visible * lh, overflow: 'hidden', WebkitMaskImage: mask || undefined, maskImage: mask || undefined, WebkitMaskComposite: masks.length > 1 ? 'source-in' : undefined, maskComposite: masks.length > 1 ? 'intersect' : undefined }}>
                <div style={{ position: 'relative', transform: `translateY(${-scroll * lh}px)`, fontFamily: mono, fontSize: size, lineHeight: `${lh}px`, fontVariantLigatures: 'none' }}>
                  {cur !== null ? <div style={{ position: 'absolute', left: -pad / 2, right: -pad / 2, top: firstRow(cur.from) * lh, height: (lastRow(cur.to) - firstRow(cur.from) + 1) * lh, background: colors.codeStep, borderLeft: `${u * 0.6}px solid ${colors.accent}`, borderRadius: u * 0.6 }} /> : null}
                  {rows.map((row, i) => {
                    const hot = lit.includes(row.line + 1) || (cur !== null && row.line + 1 >= cur.from && row.line + 1 <= cur.to)
                    return (
                      <div key={i} style={{ position: 'relative', display: 'flex', whiteSpace: 'pre', height: lh, opacity: lineOpacity(row.line + 1) }}>
                        <span style={{ width: gutter, flexShrink: 0, textAlign: 'right', paddingRight: size * CHAR, boxSizing: 'border-box', color: hot ? colors.accent : colors.dim }}>{row.first ? row.line + 1 : '↪'}</span>
                        {/* Сдвиг таблицы — внутри своей полосы: номера строк стоят на месте. */}
                        <div style={{ flex: 1, minWidth: 0, overflow: fit.overflowX > 0 ? 'hidden' : 'visible' }}>
                          <span style={{ display: 'inline-block', color: lit.includes(row.line + 1) ? colors.accent : colors.text, fontWeight: hot ? 600 : 400, transform: `translateX(${-pan}px)` }}>{row.text || ' '}</span>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            </div>
            {hasNotes ? (
              <div style={{ height: noteH, flexShrink: 0, display: 'flex', alignItems: 'center', marginTop: u * 1.5 }}>
                {cur?.note ? (
                  <div key={si} style={{ fontSize: noteSize, fontWeight: 800, color: colors.accent, lineHeight: 1.15, opacity: interpolate(frame - starts[si], [0, 10], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) }}>
                    {cur.note}
                  </div>
                ) : null}
              </div>
            ) : null}
          </>
        )
      }}
    </Box>
  )
}

// ───────────────────────────── схема ─────────────────────────────

export function DiagramView({ brick, p }: { brick: DiagramBrick; p: SceneBrickProps }) {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const { u, wide } = p
  const id = useId().replace(/[^a-zA-Z0-9]/g, '')
  // С циклом шаги кончаются раньше: хвост сцены — бегущей подсветке.
  const base = defaultWindow(p.frames, fps)
  const window = brick.loop.length > 0 ? { from: base.from, to: Math.max(base.from, Math.floor(p.frames * 0.6)) } : base
  const starts = useStarts(brick.steps, p.frames, p.spoken, window)
  const current = currentStep(starts, frame)
  const revealAt = new Map<string, number>()
  brick.steps.forEach((step, i) => step.nodes.forEach((node) => revealAt.has(node) || revealAt.set(node, starts[i])))
  const shown = (node: string) => interpolate(frame, [revealAt.get(node)!, revealAt.get(node)! + 14], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease })

  // Бегущая подсветка: после последнего шага по кругу, узел за 0,9 с.
  const loopStart = (starts.at(-1) ?? 0) + 20
  const per = Math.round(0.9 * fps)
  const loopPos = brick.loop.length > 0 && frame >= loopStart ? ((frame - loopStart) / per) % brick.loop.length : -1
  const glow = (node: string) => {
    const k = brick.loop.indexOf(node)
    if (k < 0 || loopPos < 0) return 0
    const d = Math.abs(loopPos - k)
    return Math.max(0, 1 - Math.min(d, brick.loop.length - d))
  }
  const edgeGlow = (from: string, to: string) => {
    if (loopPos < 0) return 0
    const a = brick.loop.indexOf(from)
    const b = brick.loop.indexOf(to)
    if (a < 0 || b < 0 || (a + 1) % brick.loop.length !== b || Math.floor(loopPos) !== a) return 0
    return 1 - (loopPos - a) * 0.6
  }
  const nowNodes = new Set(loopPos < 0 && current >= 0 ? brick.steps[current].nodes : [])

  return (
    <Box>
      {(w, h) => {
        const L = layoutDiagram(brick, w, h, u, wide)
        const edgeFont = u * EDGE_FONT
        const stroke = u * 0.45
        return (
          <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ overflow: 'visible' }}>
            <defs>
              {(['dim', 'hot'] as const).map((kind) => (
                <marker key={kind} id={`${id}-${kind}`} viewBox="0 0 10 10" refX="8" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
                  <path d="M0 0 L10 5 L0 10 z" fill={kind === 'hot' ? colors.accent : colors.dim} />
                </marker>
              ))}
            </defs>
            {brick.edges.map((edge, i) => {
              const a = L.pos.get(edge.from)!
              const b = L.pos.get(edge.to)!
              const dx = b.x - a.x
              const dy = b.y - a.y
              const len = Math.hypot(dx, dy) || 1
              const ux = dx / len
              const uy = dy / len
              // Стрелки туда и обратно между одними узлами разводятся в стороны, иначе легли бы одна на другую.
              const twin = brick.edges.some((e) => e.from === edge.to && e.to === edge.from)
              const off = twin ? u * 1.4 : 0
              const ox = -uy * off
              const oy = ux * off
              // Стрелка начинается и кончается на краю прямоугольника узла, а не в его центре.
              const clip = Math.min(ux === 0 ? Infinity : L.nodeW / 2 / Math.abs(ux), uy === 0 ? Infinity : L.nodeH / 2 / Math.abs(uy)) + u * 0.8
              const x1 = a.x + ux * clip + ox
              const y1 = a.y + uy * clip + oy
              const x2 = b.x - ux * (clip + u * 0.4) + ox
              const y2 = b.y - uy * (clip + u * 0.4) + oy
              const from = Math.max(revealAt.get(edge.from)!, revealAt.get(edge.to)!)
              const draw = interpolate(frame, [from + 6, from + 20], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing: ease })
              const g = edgeGlow(edge.from, edge.to)
              const labelW = edge.label === null ? 0 : edge.label.length * edgeFont * 0.58 + u * 2
              const mx = (x1 + x2) / 2
              const my = (y1 + y2) / 2
              return (
                <g key={i} opacity={draw > 0 ? 1 : 0}>
                  <line x1={x1} y1={y1} x2={x1 + (x2 - x1) * draw} y2={y1 + (y2 - y1) * draw} stroke={g > 0 ? colors.accent : colors.dim} strokeWidth={stroke * (1 + g * 0.8)} strokeLinecap="round" markerEnd={draw > 0.95 ? `url(#${id}-${g > 0 ? 'hot' : 'dim'})` : undefined} />
                  {edge.label !== null && Math.abs(uy) > Math.abs(ux) ? (
                    // Стрелка сверху вниз короткая: подпись на ней закрыла бы её целиком, поэтому подпись — справа.
                    <text x={mx + u * 1.4} y={my + edgeFont * 0.35} opacity={draw} textAnchor="start" fontSize={edgeFont} fill={colors.text} fontFamily={sans}>
                      {edge.label}
                    </text>
                  ) : edge.label !== null ? (
                    <g opacity={draw}>
                      <rect x={mx - labelW / 2} y={my - edgeFont * 0.85} width={labelW} height={edgeFont * 1.7} rx={u} fill={colors.background} opacity={0.92} />
                      <text x={mx} y={my + edgeFont * 0.35} textAnchor="middle" fontSize={edgeFont} fill={colors.text} fontFamily={sans}>
                        {edge.label}
                      </text>
                    </g>
                  ) : null}
                </g>
              )
            })}
            {brick.nodes.map((node) => {
              const at = L.pos.get(node.id)!
              const s = shown(node.id)
              const g = glow(node.id)
              const now = nowNodes.has(node.id)
              const hot = now || g > 0.3
              return (
                <g key={node.id} opacity={s} transform={`translate(${at.x - L.nodeW / 2}, ${at.y - L.nodeH / 2 + (1 - s) * u * 2})`}>
                  {g > 0 ? <rect x={-u} y={-u} width={L.nodeW + 2 * u} height={L.nodeH + 2 * u} rx={u * 3} fill={colors.accent} opacity={g * 0.25} /> : null}
                  <rect width={L.nodeW} height={L.nodeH} rx={u * 2.4} fill={hot ? '#2c2834' : colors.card} stroke={hot ? colors.accent : colors.line} strokeWidth={u * (hot ? 0.5 : 0.3)} />
                  <foreignObject width={L.nodeW} height={L.nodeH}>
                    <div style={{ width: L.nodeW, height: L.nodeH, boxSizing: 'border-box', padding: `0 ${u * 1.5}px`, display: 'flex', alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontFamily: sans, fontWeight: 700, fontSize: L.font, lineHeight: 1.12, color: g > 0.5 ? colors.accent : colors.text }}>
                      {node.label}
                    </div>
                  </foreignObject>
                </g>
              )
            })}
          </svg>
        )
      }}
    </Box>
  )
}
