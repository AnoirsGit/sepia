// Кирпичи в кадре: окно терминала с печатающимся логом и счётчик «отправлено на карту / картинок».
// Расчёт времени — в src/film/bricks.ts, здесь только рисование. Движение — только от номера кадра, как во всём Film.
// Размеры — доли короткой стороны кадра `u`, как в Film.tsx: в 9:16 и 16:9 одинаково крупно.
import { useLayoutEffect, useRef, useState } from 'react'
import { interpolate, useCurrentFrame, useVideoConfig } from 'remotion'
import type { Brick, CounterBrick, TerminalBrick } from '../contract.ts'
import { counterAt, scheduleLog } from '../film/bricks.ts'
import { readableFloor } from '../film/codefit.ts'
import { highlightedLines } from './highlight.ts'
import { CodeView, CompareView, DiagramView, QuizView, StepsView, SummaryView, type SceneBrickProps } from './SceneBricks.tsx'

// Те же цвета, что в Film.tsx, плюс два своих: тревога (сбой, лишняя задача) и «всё сошлось».
const colors = {
  background: '#17161b',
  text: '#f2efe6',
  dim: '#a8a296',
  accent: '#e3b65f',
  card: '#232129',
  terminal: '#0f0e12',
  bar: '#1d1b22',
  alarm: '#e5534b',
  good: '#7fb77e',
}
const mono = 'monospace'

/** Окно терминала. Строки встают по расписанию; что не влезло сверху — уезжает вверх, как в настоящем терминале. */
function Terminal({ brick, illustration, frames, u, wide }: { brick: TerminalBrick; illustration: string; frames: number; u: number; wide: boolean }) {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const { at, typeFrom } = scheduleLog(brick.lines, frames, fps)
  // Подсветка — по тому же правилу, что у кода: кусок в `…` из описания иллюстрации («строка `kill -9` подсвечена»).
  const lit = highlightedLines(brick.lines.map((line) => line.text).join('\n'), illustration)
  // Шрифт не мельче порога читаемости кода на телефоне (readableFloor, ~30 px при 1080). Длинная строка переносится с
  // отступом под меткой времени.
  const size = Math.max(u * (wide ? 2.8 : 2.6), readableFloor(u))
  const stampWidth = brick.lines.some((line) => line.stamp !== null) ? '9ch' : '0'
  const shown = brick.lines.map((_, i) => frame >= typeFrom[i]).lastIndexOf(true)
  const typing = shown >= 0 && frame < at[shown] && brick.lines[shown].command
  const blink = Math.floor(frame / 15) % 2 === 0
  // Переполнено ли окно — меряем после отрисовки, как CodeColumn в Film.tsx: только тогда сверху нужно затухание.
  // scrollHeight коробки тут не поможет: при flex-end лишнее уходит вверх, а туда прокрутки нет. Сравниваем высоту
  // содержимого с местом в коробке.
  const box = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pad = u * 1.2
  const [overflow, setOverflow] = useState(false)
  useLayoutEffect(() => {
    if (box.current === null || content.current === null) return
    const over = content.current.offsetHeight > box.current.clientHeight - 2 * pad + 1
    if (over !== overflow) setOverflow(over)
  })
  const cursor = <span style={{ display: 'inline-block', width: '0.6em', height: '1.1em', verticalAlign: '-0.2em', background: colors.accent, opacity: blink ? 0.9 : 0.15 }} />

  return (
    <div style={{ flex: '1 1 0', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', background: colors.terminal, borderRadius: u * 1.2, overflow: 'hidden', border: `${u * 0.15}px solid ${colors.card}` }}>
      <div style={{ flexShrink: 0, display: 'flex', alignItems: 'center', gap: u * 0.8, padding: `${u * 0.9}px ${u * 1.4}px`, background: colors.bar }}>
        {['#ff5f57', '#febc2e', '#28c840'].map((c) => (
          <div key={c} style={{ width: u * 1.2, height: u * 1.2, borderRadius: u, background: c, opacity: 0.85 }} />
        ))}
        <div style={{ flex: 1, textAlign: 'center', fontFamily: mono, fontSize: u * 1.9, color: colors.dim, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
          {brick.title ?? ''}
        </div>
      </div>
      {/* Прокрутка без замеров: коробка прижимает содержимое к низу (flex-end), а внутренняя обёртка не ниже коробки
          (flex 1 0 auto). Пока строк мало — они сверху; когда больше — лишние уходят за верхний край. */}
      <div ref={box} style={{ flex: '1 1 0', minHeight: 0, overflow: 'hidden', display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', padding: `${pad}px ${u * 1.6}px`, position: 'relative' }}>
        {/* Верхняя строка, уехавшая наполовину, тонет в затухании, а не режется по буквам. */}
        {overflow ? <div style={{ position: 'absolute', left: 0, right: 0, top: 0, height: size * 2, background: `linear-gradient(${colors.terminal}, transparent)`, zIndex: 1 }} /> : null}
        <div ref={content} style={{ flex: '1 0 auto', fontFamily: mono, fontSize: size, lineHeight: 1.35 }}>
          {brick.lines.slice(0, shown + 1).map((line, i) => {
            const hot = lit.includes(i)
            // Строка с подсветкой вспыхивает, когда появляется, и остаётся отмеченной.
            const flash = hot ? interpolate(frame - at[i], [0, 18], [0.6, 0.28], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }) : 0
            const typed = line.command && frame < at[i] ? line.text.slice(0, Math.floor(((frame - typeFrom[i]) / Math.max(1, at[i] - typeFrom[i])) * line.text.length)) : line.text
            const isCommand = line.command
            return (
              <div
                key={i}
                style={{
                  display: 'grid',
                  gridTemplateColumns: `${stampWidth} 1fr`,
                  columnGap: stampWidth === '0' ? 0 : '1ch',
                  background: hot ? `rgba(229, 83, 75, ${flash})` : 'transparent',
                  borderLeft: `${u * 0.5}px solid ${hot ? colors.alarm : 'transparent'}`,
                  paddingLeft: u * 0.8,
                  opacity: line.command ? 1 : interpolate(frame - at[i], [0, 4], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' }),
                }}
              >
                <span style={{ color: colors.dim }}>{line.stamp ?? ''}</span>
                <span style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', color: hot ? colors.text : isCommand ? colors.accent : colors.text, fontWeight: hot || isCommand ? 700 : 400 }}>
                  {typed === '' ? ' ' : typed}
                  {typing && i === shown ? cursor : null}
                </span>
              </div>
            )
          })}
          {/* Курсор ждёт на новой строке, пока ничего не набирают: терминал живой, а не картинка. */}
          {!typing ? <div style={{ paddingLeft: u * 1.3 }}>{cursor}</div> : null}
        </div>
      </div>
    </div>
  )
}

/** Ряд квадратиков: по одному на задачу или картинку. Лишняя отправка — красная: её видно без чисел. */
function Tally({ total, filled, alarm, u }: { total: number; filled: number; alarm: [number, number]; u: number }) {
  if (total > 40) return null // больше сорока квадратиков — уже рябь, а не счёт
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: u * 0.45, marginTop: u * 0.8 }}>
      {Array.from({ length: total }, (_, k) => (
        <div
          key={k}
          style={{
            width: u * 2.6,
            height: u * 2.6,
            borderRadius: u * 0.4,
            background: k < filled ? (k >= alarm[0] && k < alarm[1] ? colors.alarm : colors.accent) : 'transparent',
            border: `${u * 0.2}px solid ${k < filled ? 'transparent' : colors.card}`,
            boxSizing: 'border-box',
          }}
        />
      ))}
    </div>
  )
}

function Counter({ brick, frames, u, wide, fill }: { brick: CounterBrick; frames: number; u: number; wide: boolean; fill: boolean }) {
  const frame = useCurrentFrame()
  const { fps } = useVideoConfig()
  const state = counterAt(brick, frame, frames, fps)
  const extra = brick.sent.total > brick.images.total
  // Квадратики отправок по порядку: до сбоя after+1 отправок (последняя — задача, бывшая на карте), сразу за ними —
  // повторы. Их и красим красным: лишняя задача видна на своём месте, даже без чисел.
  const firstDuplicate = (brick.failure?.after ?? 0) + 1
  const sentAlarm: [number, number] = [firstDuplicate, firstDuplicate + state.duplicates]
  const killed = state.killedAt !== null
  const killFlash = killed ? interpolate(frame - state.killedAt!, [0, 8, 40], [0, 1, 0.75], { extrapolateRight: 'clamp' }) : 0
  // В 9:16 числа тоже рядом, но мельче: столбиком счётчик с квадратиками выше половины тела кадра и под
  // терминалом обрезался сверху и снизу (ролик о sepia, 10.12.2026).
  const big = u * (wide ? 14 : 9)

  const row = (label: string, value: number, total: number, alarm: [number, number], color: string) => (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: u * 2.8, color: colors.dim, lineHeight: 1.2 }}>{label}</div>
      <div style={{ fontFamily: mono, fontSize: big, fontWeight: 800, lineHeight: 1.05, color, fontVariantNumeric: 'tabular-nums' }}>{value}</div>
      <Tally total={total} filled={value} alarm={alarm} u={u} />
    </div>
  )

  const sentColor = state.finished && extra ? colors.alarm : state.finished ? colors.good : colors.accent
  const imagesColor = state.finished && !extra ? colors.good : colors.text

  return (
    // Под терминалом в 9:16 счётчик берёт высоту по содержимому, а остаток — терминал: его лог и так прижат к низу и
    // уходит вверх, а у счётчика срезать нечего — без числа он не читается. Один или в 16:9 — делит тело поровну.
    <div style={{ flex: fill ? '1 1 0' : '0 0 auto', minHeight: 0, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: u * (wide ? 2.4 : 1.2), background: colors.card, borderRadius: u * 1.6, padding: u * (wide ? 3 : 2), position: 'relative', overflow: 'hidden' }}>
      {/* Числа рядом в обоих форматах — «21 | 20» читается одним взглядом. */}
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: u * (wide ? 4 : 3) }}>
        {row(brick.sent.label, state.sent, brick.sent.total, sentAlarm, sentColor)}
        {row(brick.images.label, state.images, brick.images.total, [0, 0], imagesColor)}
      </div>
      <div style={{ minHeight: u * 5, display: 'flex', alignItems: 'center', gap: u * 1.6, flexWrap: 'wrap' }}>
        {killed && brick.failure !== null && brick.failure.label !== '' ? (
          <div style={{ fontFamily: mono, fontSize: u * 3.4, fontWeight: 800, color: colors.background, background: colors.alarm, padding: `${u * 0.4}px ${u * 1.4}px`, borderRadius: u * 0.8, opacity: killFlash }}>
            {brick.failure.label}
          </div>
        ) : null}
        {state.finished && brick.result !== null ? (
          <div style={{ fontSize: u * 3.6, fontWeight: 700, color: extra ? colors.alarm : colors.good }}>{brick.result}</div>
        ) : null}
      </div>
    </div>
  )
}

/**
 * Тело кадра сцены с кирпичами: вместо карточки и кода. Два кирпича в сцене делят тело: в 16:9 — рядом, в 9:16 —
 * один над другим. `frames` — сколько кадров звучит голос: кирпич укладывает своё действие в это время; `spoken` —
 * звучащие слова с кадрами (после `--align`), по ним шаги встают на свои `@слова`.
 */
export function BrickBody({ bricks, ...p }: { bricks: Brick[] } & SceneBrickProps) {
  const { illustration, frames, u, wide } = p
  return (
    <>
      {bricks.map((brick, i) => {
        if (brick.kind === 'терминал') return <Terminal key={i} brick={brick} illustration={illustration} frames={frames} u={u} wide={wide} />
        if (brick.kind === 'счётчик') return <Counter key={i} brick={brick} frames={frames} u={u} wide={wide} fill={wide || bricks.length === 1} />
        if (brick.kind === 'схема') return <DiagramView key={i} brick={brick} p={p} />
        if (brick.kind === 'сравнение') return <CompareView key={i} brick={brick} p={p} />
        if (brick.kind === 'шаги') return <StepsView key={i} brick={brick} p={p} />
        if (brick.kind === 'итог') return <SummaryView key={i} brick={brick} p={p} />
        if (brick.kind === 'вопрос') return <QuizView key={i} brick={brick} p={p} />
        return <CodeView key={i} brick={brick} p={p} />
      })}
    </>
  )
}
