// Сцена вокруг содержимого: фон, вход и выход сцены, слова, выезжающие из-под маски, титул урока.
// Здесь только оформление и движение; что лежит в кадре и как разложено — Film.tsx, кирпичи и Art.tsx.
// Все значения — из темы (src/film/theme.ts). Движение — только от номера кадра, как во всём Film.
import type { CSSProperties, ReactNode } from 'react'
import { AbsoluteFill, Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion'
import { theme } from '../film/theme.ts'

const { color, font, motion } = theme
export const easeOut = Easing.bezier(...theme.easeOut)
const easeInOut = Easing.bezier(...theme.easeInOut)

/** 0..1 от кадра `at` за `len` кадров с мягкой остановкой. */
export function progress(frame: number, at: number, len: number, easing = easeOut): number {
  return interpolate(frame, [at, at + len], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing })
}

/**
 * Фон под всем фильмом, один на все сцены: тёплое пятно «света лампы» медленно плывёт, по краям — виньетка, поверх —
 * едва заметная редакционная сетка. Сетка и пятно движутся медленнее содержимого (параллакс): кадр живой, но
 * читать не мешает. Рисуется вне сцен, поэтому при смене сцены фон не мигает.
 */
export function Backdrop() {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const u = Math.min(width, height) / 100
  const t = frame / motion.glowPeriod
  const cx = 32 + Math.sin(t) * 10
  const cy = 22 + Math.cos(t * 0.8) * 8
  const cell = u * 12
  const drift = (frame * motion.parallax) % cell
  return (
    <AbsoluteFill style={{ background: color.background }}>
      <AbsoluteFill style={{ background: `radial-gradient(ellipse ${width * 0.75}px ${height * 0.65}px at ${cx}% ${cy}%, ${color.glow} 0%, transparent 70%)` }} />
      <AbsoluteFill
        style={{
          backgroundImage: `linear-gradient(${color.line} 1px, transparent 1px), linear-gradient(90deg, ${color.line} 1px, transparent 1px)`,
          backgroundSize: `${cell}px ${cell}px`,
          backgroundPosition: `${drift}px ${drift * 0.5}px`,
          opacity: 0.22,
        }}
      />
      <AbsoluteFill style={{ background: 'radial-gradient(ellipse 78% 72% at 50% 45%, transparent 55%, rgba(0, 0, 0, 0.5) 100%)' }} />
    </AbsoluteFill>
  )
}

/**
 * Вход и выход сцены. Вход — акцентная плашка прочёсывает кадр слева направо, за ней открывается новая сцена
 * (переход кинетики lantern, вариант 01). Выход — сцена гаснет и уходит влево за последние кадры; они приходятся на
 * паузу после голоса, поэтому длина ролика и звук не меняются. За сцену камера чуть наезжает — кадр не стоит мёртво.
 */
export function SceneMotion({ duration, children }: { duration: number; children: ReactNode }) {
  const frame = useCurrentFrame()
  const { width } = useVideoConfig()
  const enter = progress(frame, 0, motion.enter, easeInOut)
  const exit = progress(frame, duration - motion.exit, motion.exit, easeInOut)
  const x = enter * 130 - 6 // правый край открытой части, % ширины; плашка уходит за кадр
  const scale = 1 + motion.push * (frame / Math.max(1, duration))
  const style: CSSProperties = {
    transform: `translateX(${-exit * width * 0.04}px) scale(${scale})`,
    opacity: 1 - exit,
    clipPath: enter < 1 ? `inset(0 ${Math.max(0, 100 - x)}% 0 0)` : undefined,
  }
  return (
    <AbsoluteFill>
      <AbsoluteFill style={style}>{children}</AbsoluteFill>
      {enter < 1 ? (
        <>
          <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${x - 4}%`, width: '4%', background: color.accent }} />
          <div style={{ position: 'absolute', top: 0, bottom: 0, left: `${x - 6}%`, width: '1.2%', background: color.accent, opacity: 0.45 }} />
        </>
      ) : null}
    </AbsoluteFill>
  )
}

/**
 * Текст, слова которого по очереди выезжают из-под маски. Кусок в `обратных кавычках` — код: моноширинный,
 * акцентный, едет целиком и не рвётся. Маска с запасом снизу, чтобы хвосты «у», «р», «д» не срезались.
 */
export function KineticText({ text, at, codeColor = color.accent }: { text: string; at: number; codeColor?: string }) {
  const frame = useCurrentFrame()
  const pieces = text.split('`').flatMap((piece, i) =>
    i % 2 === 1 ? [{ text: piece, code: true }] : piece.split(' ').filter((w) => w !== '').map((w) => ({ text: w, code: false })),
  )
  return (
    <>
      {pieces.map((piece, i) => {
        const p = progress(frame, at + i * motion.wordStagger, motion.word)
        return (
          <span key={i}>
            <span style={{ display: 'inline-block', overflow: 'hidden', verticalAlign: 'top', paddingBottom: '0.14em', marginBottom: '-0.14em' }}>
              <span
                style={{
                  display: 'inline-block',
                  transform: `translateY(${(1 - p) * 105}%)`,
                  ...(piece.code ? { fontFamily: font.mono, color: codeColor, whiteSpace: 'nowrap', letterSpacing: 0 } : null),
                }}
              >
                {piece.text}
              </span>
            </span>
            {i < pieces.length - 1 ? ' ' : ''}
          </span>
        )
      })}
    </>
  )
}

/**
 * Титул урока перед первой сценой: курс мелко акцентом, название урока крупно, линейка-акцент растёт под ним.
 * Звука нет: это пауза «сейчас начнётся», как обложка главы. Длина — theme.motion.introSeconds.
 */
export function Intro({ course, title, duration }: { course: string; title: string; duration: number }) {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const u = Math.min(width, height) / 100
  const wide = width > height
  const rule = progress(frame, 14, 22)
  return (
    <SceneMotion duration={duration}>
      <AbsoluteFill style={{ padding: `0 ${wide ? u * 14 : u * 9}px`, display: 'flex', flexDirection: 'column', justifyContent: 'center', fontFamily: font.sans, color: color.text }}>
        <div style={{ fontSize: u * theme.size.introKicker, fontWeight: 700, color: color.accent, letterSpacing: u * 0.4, textTransform: 'uppercase', marginBottom: u * 2.4 }}>
          <KineticText text={course} at={2} />
        </div>
        <div style={{ fontSize: u * theme.size.introTitle, fontWeight: 800, lineHeight: 1.08, letterSpacing: `${font.tracking}em`, maxWidth: wide ? '80%' : '100%' }}>
          <KineticText text={title} at={6} />
        </div>
        <div style={{ height: u * 0.7, width: u * 22 * rule, borderRadius: u, background: color.accent, marginTop: u * 4 }} />
      </AbsoluteFill>
    </SceneMotion>
  )
}
