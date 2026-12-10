// Что рисуется в кадре. Сцены идут подряд; в сцене — название, кадр на месте иллюстрации (Art.tsx), код и субтитры.
// Все размеры — доли короткой стороны кадра (`u`): один и тот же код читается и в 16:9, и в 9:16.
// Движение — только от номера кадра: Remotion снимает кадры по одному, CSS-анимации и часы дали бы мусор.
import { Audio } from '@remotion/media'
import { useLayoutEffect, useRef, useState } from 'react'
import { AbsoluteFill, Series, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import type { CaptionCue, CodeBlock, FilmProps, FilmScene } from '../contract.ts'
import { sceneBricks } from '../film/bricks.ts'
import { filmFrames, introFrames } from '../film/plan.ts'
import { theme } from '../film/theme.ts'
import { spokenWords } from '../film/timing.ts'
import { ArtView } from './Art.tsx'
import { BrickBody } from './Bricks.tsx'
import { useFonts } from './fonts.ts'
import { highlightedLines } from './highlight.ts'
import { Backdrop, Intro, KineticText, SceneMotion, progress } from './Stage.tsx'

// Цвета, шрифты, кегли и скорости — из темы (src/film/theme.ts), одной на весь ролик.
const colors = theme.color
const mono = theme.font.mono
const sans = theme.font.sans

/** Текст с `обратными кавычками`: сами знаки не показываем, а кусок внутри рисуем моноширинным — как код. */
function Marked({ text }: { text: string }) {
  return (
    <>
      {text.split('`').map((piece, i) =>
        i % 2 === 1 ? (
          <span key={i} style={{ fontFamily: mono, color: colors.accent }}>
            {piece}
          </span>
        ) : (
          piece
        ),
      )}
    </>
  )
}

function Code({ block, illustration, output, u, size }: { block: CodeBlock; illustration: string; output: string; u: number; size: number }) {
  const lit = highlightedLines(block.text, illustration)
  return (
    <div style={{ background: colors.code, borderRadius: u * 1.2, padding: `${u * 1.4}px ${u * 1.8}px`, flexShrink: 0 }}>
      <div style={{ fontFamily: mono, fontSize: u * 1.9, color: colors.dim, marginBottom: u * 0.6 }}>
        {block.lang ?? output}
      </div>
      {block.text.split('\n').map((line, i) => (
        <div
          key={i}
          style={{
            fontFamily: mono,
            fontSize: u * size,
            lineHeight: 1.35,
            // Пробелы в коде значимы (отступы Python); длинную строку переносим, а не уводим за край кадра.
            whiteSpace: 'pre-wrap',
            overflowWrap: 'anywhere',
            background: lit.includes(i) ? colors.accentLine : 'transparent',
            borderLeft: `${u * 0.5}px solid ${lit.includes(i) ? colors.accent : 'transparent'}`,
            paddingLeft: u * 1,
          }}
        >
          {line === '' ? ' ' : line}
        </div>
      ))}
    </div>
  )
}

// Размер шрифта кода в долях `u`: крупный, пока код влезает, но не мельче предела. Вертикаль смотрят с телефона,
// там предел выше: мелкий код на экране в ладонь не прочесть, лучше обрезать хвост, чем показать нечитаемое.
const CODE_MAX = 2.7
const CODE_MIN_WIDE = 1.7
const CODE_MIN_TALL = 2.4
const CODE_STEP = 0.1

/**
 * Блоки кода сцены. Сколько кода влезет, заранее не посчитать: строки переносятся, а ширина буквы зависит от
 * шрифта машины. Поэтому меряем: после отрисовки, если содержимое выше коробки, уменьшаем шрифт на шаг и рисуем
 * снова. useLayoutEffect успевает до снимка кадра, так что в ролик попадает уже подобранный размер. Не влез и на
 * самом мелком — низ обрезается с затуханием, как у карточки, а не рубится посреди строки.
 */
function CodeColumn({ scene, output, u, wide }: { scene: FilmScene; output: string; u: number; wide: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState(CODE_MAX)
  const [clipped, setClipped] = useState(false)
  const min = wide ? CODE_MIN_WIDE : CODE_MIN_TALL
  useLayoutEffect(() => {
    const el = box.current
    if (el === null || el.scrollHeight <= el.clientHeight) return
    if (size > min) setSize(Math.max(min, Math.round((size - CODE_STEP) * 10) / 10))
    else setClipped(true)
  }, [size, min])

  return (
    <div
      ref={box}
      style={{
        flex: wide ? '1 1 0' : '0 1 auto',
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: u * 1.4,
      }}
    >
      {scene.code.map((block, i) => (
        <Code key={i} block={block} illustration={scene.illustration} output={output} u={u} size={size} />
      ))}
      {clipped ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            height: u * 7,
            background: `linear-gradient(transparent, ${colors.background})`,
          }}
        />
      ) : null}
    </div>
  )
}

function SceneView({ scene, props, before, total }: { scene: FilmScene; props: FilmProps; before: number; total: number }) {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const u = Math.min(width, height) / 100
  const wide = width > height
  const { safe } = props.profile
  const cue = scene.captions.find((c) => c.from <= frame && frame < c.to)
  // Тело кадра поднимается и проявляется, пока плашка входа прочёсывает кадр: заметно, что сцена сменилась, и не отвлекает.
  const appear = progress(frame, 4, theme.motion.enter)
  const captionSize = u * theme.size.caption
  // Сколько фильма позади — заполненная часть линейки колонтитула: зритель видит, где он в уроке.
  const through = Math.min(1, (before + frame) / Math.max(1, total))
  const hasCode = scene.code.length > 0
  // Сцена с кирпичом (```кирпич …) рисует его вместо карточки и кода. Действие кирпича укладывается в голос:
  // последний субтитр кончается там, где кончается звук; без субтитров — вся сцена.
  const bricks = sceneBricks(scene.code)
  const voiceFrames = scene.captions.at(-1)?.to ?? scene.durationInFrames

  return (
    // Фон рисует Backdrop под всем фильмом; сцена прозрачна, поэтому вход новой сцены открывает тот же фон.
    <AbsoluteFill style={{ color: colors.text, fontFamily: sans }}>
      {scene.audio !== null ? <Audio src={staticFile(scene.audio)} /> : null}
      <SceneMotion duration={scene.durationInFrames}>
      <div
        style={{
          position: 'absolute',
          top: safe.top,
          right: safe.right,
          bottom: safe.bottom,
          left: safe.left,
          display: 'flex',
          flexDirection: 'column',
          gap: u * theme.space.gap,
        }}
      >
        {/* Подпись рилса висит весь рилс и не участвует в смене сцен: здесь только её место, рисует её слой ниже. */}
        {props.overlay !== null ? <OverlayChip text={props.overlay} u={u} hidden /> : null}

        {/* Редакционный колонтитул: урок слева, номер сцены справа, под ними линейка — сколько урока позади. */}
        <div style={{ flexShrink: 0 }}>
          <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: props.overlay === null ? 'space-between' : 'flex-start', gap: u * 3 }}>
            {props.overlay === null ? (
              <div style={{ fontSize: u * theme.size.lesson, color: colors.dim, minWidth: 0 }}>
                <Marked text={props.title} />
              </div>
            ) : null}
            <div style={{ fontSize: u * theme.size.kicker, fontWeight: 700, color: colors.accent, letterSpacing: u * 0.3, textTransform: 'uppercase', whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums', flexShrink: 0 }}>
              {props.labels.scene} {String(scene.number).padStart(2, '0')}
              {props.overlay === null ? <span style={{ color: colors.dim }}> / {String(props.scenes.length).padStart(2, '0')}</span> : null}
            </div>
          </div>
          <div style={{ marginTop: u * 0.6, height: u * theme.space.rule, background: colors.line, position: 'relative' }}>
            <div style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${through * 100}%`, background: colors.accent }} />
          </div>
        </div>

        <div style={{ flexShrink: 0, fontSize: u * (wide ? theme.size.title : theme.size.titleTall), fontWeight: 800, lineHeight: 1.12, letterSpacing: `${theme.font.tracking}em` }}>
          <KineticText text={scene.title} at={6} />
        </div>

        {/* Тело кадра занимает всё между названием и субтитрами; что не влезло — обрезается, а не толкает субтитры. */}
        <div
          style={{
            flex: '1 1 0',
            minHeight: 0,
            overflow: 'hidden',
            display: 'flex',
            flexDirection: wide ? 'row' : 'column',
            gap: u * 2,
            opacity: appear,
            // Тело поднимается чуть позже заголовка и на другую высоту — слои движутся по-разному, кадр объёмнее.
            transform: `translateY(${(1 - appear) * u * theme.motion.rise}px)`,
          }}
        >
          {/* Кирпич занимает тело целиком; иначе — кадр от art и код. Отступ ниже не сдвинут нарочно: дифф меньше. */}
          {bricks.length > 0 ? <BrickBody bricks={bricks} illustration={scene.illustration} frames={voiceFrames} spoken={spokenWords(scene.captions)} labels={props.labels} u={u} wide={wide} /> : <>
          {/* Кадр на месте иллюстрации. В вертикали код важнее схемы: его зритель читает, поэтому схема берёт остаток
              места (основа 0), но не меньше трети тела; схема уменьшается целиком, а не режется. */}
          {scene.art.length > 0 ? (
            <div
              style={{
                flex: '1 1 0',
                minHeight: wide ? 0 : u * 30,
                minWidth: 0,
                position: 'relative',
              }}
            >
              <ArtView beats={scene.art} frame={frame} duration={scene.durationInFrames} u={u} palette={colors} />
            </div>
          ) : null}
          {hasCode ? <CodeColumn scene={scene} output={props.labels.output} u={u} wide={wide} /> : null}
          </>}
        </div>

        {/* Своё место субтитрам: две строки всегда, даже на паузе, — тогда тело кадра не прыгает. Прижаты к низу
            безопасной зоны: в вертикали сразу под ними начинается подпись площадки, и глаз идёт от одной к другой. */}
        <div
          style={{
            flexShrink: 0,
            height: captionSize * 1.25 * 2 + u * 2,
            overflow: 'hidden',
            display: 'flex',
            alignItems: 'flex-end',
            justifyContent: 'center',
          }}
        >
          {cue ? (
            <div
              style={{
                background: colors.shade,
                borderRadius: u * 1,
                padding: `${u * 0.5}px ${u * 1.4}px`,
                fontSize: captionSize,
                fontWeight: 600,
                lineHeight: 1.25,
                textAlign: 'center',
              }}
            >
              <CueText cue={cue} frame={frame} />
            </div>
          ) : null}
        </div>
      </div>
      </SceneMotion>
      {props.overlay !== null ? (
        <div style={{ position: 'absolute', top: safe.top, left: safe.left, right: safe.right, display: 'flex' }}>
          <OverlayChip text={props.overlay} u={u} />
        </div>
      ) : null}
    </AbsoluteFill>
  )
}

/** Подпись рилса на акцентной плашке. `hidden` — только занять место в колонке сцены, рисует её слой поверх. */
function OverlayChip({ text, u, hidden = false }: { text: string; u: number; hidden?: boolean }) {
  return (
    <div
      style={{
        alignSelf: 'flex-start',
        background: colors.accent,
        color: colors.background,
        fontWeight: 700,
        fontSize: u * 4,
        lineHeight: 1.2,
        padding: `${u * 0.8}px ${u * 1.6}px`,
        borderRadius: u * 1,
        flexShrink: 0,
        visibility: hidden ? 'hidden' : 'visible',
      }}
    >
      {/* На ярком фоне акцентный цвет кода не виден, поэтому подпись — без выделения кусков. */}
      {text.replaceAll('`', '')}
    </div>
  )
}

/** Текст показа; с метками слов (`--align`) звучащее слово — акцентом, остальные — как были. */
function CueText({ cue, frame }: { cue: CaptionCue; frame: number }) {
  const starts = cue.words
  const words = cue.text.split(' ')
  if (!starts || starts.length !== words.length) return <>{cue.text}</>
  const current = starts.findLastIndex((start) => start <= frame)
  return (
    <>
      {words.map((word, i) => (
        <span key={i} style={i === current ? { color: colors.accent } : undefined}>
          {i > 0 ? ' ' : ''}
          {word}
        </span>
      ))}
    </>
  )
}

export function Film(props: FilmProps) {
  // Пока шрифты из репо не загрузились, кадр не рисуем: кирпичи меряют текст, мерка по чужому шрифту была бы неверной.
  const ready = useFonts()
  if (!ready) return null
  const intro = introFrames(props)
  const total = filmFrames(props)
  const sequences = []
  // Титул урока — перед первой сценой, только у длинного ролика (см. introFrames).
  if (intro > 0) {
    sequences.push(
      <Series.Sequence key="intro" durationInFrames={intro}>
        <Intro course={props.lessonId.split('/')[0]} title={props.title} duration={intro} />
      </Series.Sequence>,
    )
  }
  let before = intro
  for (const scene of props.scenes) {
    sequences.push(
      <Series.Sequence key={scene.number} durationInFrames={scene.durationInFrames}>
        <SceneView scene={scene} props={props} before={before} total={total} />
      </Series.Sequence>,
    )
    before += scene.durationInFrames
  }
  return (
    <AbsoluteFill>
      <Backdrop />
      <Series>{sequences}</Series>
    </AbsoluteFill>
  )
}
