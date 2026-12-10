// Что рисуется в кадре. Сцены идут подряд; в сцене — название, кадр на месте иллюстрации (Art.tsx), код и субтитры.
// Все размеры — доли короткой стороны кадра (`u`): один и тот же код читается и в 16:9, и в 9:16.
// Движение — только от номера кадра: Remotion снимает кадры по одному, CSS-анимации и часы дали бы мусор.
import { Audio } from '@remotion/media'
import { useLayoutEffect, useRef, useState } from 'react'
import { AbsoluteFill, Series, continueRender, delayRender, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import type { CaptionCue, CodeBlock, FilmProps, FilmScene } from '../contract.ts'
import { sceneBricks } from '../film/bricks.ts'
import { glueWeakWords } from '../film/captions.ts'
import { spokenWords } from '../film/timing.ts'
import { ArtView } from './Art.tsx'
import { BrickBody } from './Bricks.tsx'
import { highlightedLines } from './highlight.ts'
import { PROBE_TAG, measureLayout } from './probe.ts'

const colors = {
  background: '#17161b',
  text: '#f2efe6',
  dim: '#a8a296',
  accent: '#e3b65f', // тёплый «сепия»-акцент: метки, подсветка строки, подпись рилса
  card: '#232129',
  code: '#0f0e12',
}
const mono = 'monospace'
const sans = 'sans-serif'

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
            background: lit.includes(i) ? 'rgba(227, 182, 95, 0.22)' : 'transparent',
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
      data-clip="code"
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

function SceneView({ scene, props }: { scene: FilmScene; props: FilmProps }) {
  const frame = useCurrentFrame()
  const { width, height } = useVideoConfig()
  const u = Math.min(width, height) / 100
  const wide = width > height
  const { safe } = props.profile
  const cue = scene.captions.find((c) => c.from <= frame && frame < c.to)
  // Кадр и код проявляются за треть секунды: заметно, что сцена сменилась, и не отвлекает.
  const appear = interpolate(frame, [0, 10], [0, 1], { extrapolateRight: 'clamp' })
  const captionSize = u * 4
  const hasCode = scene.code.length > 0
  // Сцена с кирпичом (```кирпич …) рисует его вместо карточки и кода. Действие кирпича укладывается в голос:
  // последний субтитр кончается там, где кончается звук; без субтитров — вся сцена.
  const bricks = sceneBricks(scene.code)
  const voiceFrames = scene.captions.at(-1)?.to ?? scene.durationInFrames
  const zone = useRef<HTMLDivElement>(null)

  return (
    <AbsoluteFill style={{ background: colors.background, color: colors.text, fontFamily: sans }}>
      {/* Проверке раскладки звук не нужен: стоп-кадр без него снимается быстрее. */}
      {scene.audio !== null && !props.probe ? <Audio src={staticFile(scene.audio)} /> : null}
      {props.probe ? <LayoutProbe zone={zone} scene={scene.number} /> : null}
      <div
        ref={zone}
        style={{
          position: 'absolute',
          top: safe.top,
          right: safe.right,
          bottom: safe.bottom,
          left: safe.left,
          display: 'flex',
          flexDirection: 'column',
          gap: u * 2,
        }}
      >
        {props.overlay !== null ? (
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
            }}
          >
            {/* На ярком фоне акцентный цвет кода не виден, поэтому подпись — без выделения кусков. */}
            {props.overlay.replaceAll('`', '')}
          </div>
        ) : (
          <div style={{ fontSize: u * 2.4, color: colors.dim, flexShrink: 0 }}>
            <Marked text={props.title} />
          </div>
        )}

        <div style={{ flexShrink: 0 }}>
          <div style={{ fontSize: u * 2.2, color: colors.accent, letterSpacing: u * 0.1, textTransform: 'uppercase' }}>
            {props.labels.scene} {scene.number}
          </div>
          <div style={{ fontSize: u * 4.6, fontWeight: 700, lineHeight: 1.15 }}>
            <Marked text={scene.title} />
          </div>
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
                background: 'rgba(0, 0, 0, 0.75)',
                borderRadius: u * 1,
                padding: `${u * 0.5}px ${u * 1.4}px`,
                fontSize: captionSize,
                fontWeight: 600,
                lineHeight: 1.25,
                textAlign: 'center',
                // Две строки — ровные по длине, а не полная и огрызок: так перенос ложится ближе к середине фразы.
                textWrap: 'balance',
              }}
            >
              <CueText cue={cue} frame={frame} />
            </div>
          ) : null}
        </div>
      </div>
    </AbsoluteFill>
  )
}

/**
 * Проверка раскладки (только при `probe`, из video:check): после того как кадр дорисован — со всеми подборами
 * шрифта и масштаба, которые делаются повторной отрисовкой, — меряет его и пишет находки в консоль браузера.
 * delayRender держит снимок кадра, пока замер не сделан.
 */
function LayoutProbe({ zone, scene }: { zone: React.RefObject<HTMLDivElement | null>; scene: number }) {
  const frame = useCurrentFrame()
  useLayoutEffect(() => {
    const handle = delayRender('проверка раскладки')
    // setTimeout: повторные отрисовки из useLayoutEffect (подбор шрифта, масштаб бита) к этому моменту закончены.
    const timer = setTimeout(() => {
      if (zone.current) console.log(`${PROBE_TAG} ${JSON.stringify({ scene, frame, issues: measureLayout(zone.current) })}`)
      continueRender(handle)
    }, 0)
    return () => {
      clearTimeout(timer)
      continueRender(handle)
    }
  }, [frame, scene, zone])
  return null
}

/** Текст показа; с метками слов (`--align`) звучащее слово — акцентом, остальные — как были. */
function CueText({ cue, frame }: { cue: CaptionCue; frame: number }) {
  const starts = cue.words
  const words = cue.text.split(' ')
  // Неразрывный пробел после служебного слова: строка не кончается на «в» или «и» (glueWeakWords).
  const glue = (i: number) => (i === 0 ? '' : glueWeakWords(`${words[i - 1]} ${words[i]}`).slice(words[i - 1]!.length, -words[i]!.length))
  if (!starts || starts.length !== words.length) return <>{glueWeakWords(cue.text)}</>
  const current = starts.findLastIndex((start) => start <= frame)
  return (
    <>
      {words.map((word, i) => (
        <span key={i} style={i === current ? { color: colors.accent } : undefined}>
          {glue(i)}
          {word}
        </span>
      ))}
    </>
  )
}

export function Film(props: FilmProps) {
  return (
    <Series>
      {props.scenes.map((scene) => (
        <Series.Sequence key={scene.number} durationInFrames={scene.durationInFrames}>
          <SceneView scene={scene} props={props} />
        </Series.Sequence>
      ))}
    </Series>
  )
}
