// Что рисуется в кадре. Сцены идут подряд; в сцене — название, кадр на месте иллюстрации (Art.tsx), код и субтитры.
// Все размеры — доли короткой стороны кадра (`u`): один и тот же код читается и в 16:9, и в 9:16.
// Движение — только от номера кадра: Remotion снимает кадры по одному, CSS-анимации и часы дали бы мусор.
import { Audio } from '@remotion/media'
import { useLayoutEffect, useRef, useState } from 'react'
import { AbsoluteFill, Series, interpolate, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import type { CaptionCue, CodeBlock, FilmProps, FilmScene } from '../contract.ts'
import { sceneBricks } from '../film/bricks.ts'
import { spokenWords } from '../film/timing.ts'
import { ArtView } from './Art.tsx'
import { BrickBody } from './Bricks.tsx'
import { FILM_CODE, LINE, LINE_OPACITY, filmCodeColumn, fitCode, filmCodeBox, panAt } from '../film/codefit.ts'
import { highlightedLines } from './highlight.ts'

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

/**
 * Один блок кода. Кегль, перенос и таблица — `fitCode` (src/film/codefit.ts): по самой длинной строке, не мельче
 * порога телефона; длинная строка переносится по смыслу с отступом продолжения и значком ↪ слева, таблица не
 * переносится (столбцы держатся пробелами) — ужимается, а шире окна — медленно едет вбок.
 */
function Code({ block, illustration, output, u, wide, width, height, frames }: { block: CodeBlock; illustration: string; output: string; u: number; wide: boolean; width: number; height: number; frames: number }) {
  const frame = useCurrentFrame()
  const lit = highlightedLines(block.text, illustration)
  const fit = fitCode(block.text.split('\n'), filmCodeBox(width, height, u, wide))
  const pan = panAt(frame, frames, fit.overflowX)
  const fade = u * 6
  // Таблица шире окна: затухает тот край, за которым ещё есть столбцы.
  // Не влезло по высоте — окно стоит так, чтобы подсвеченная строка была видна (с рядом над ней), а края затухают.
  const lh = fit.size * LINE
  const total = fit.rows.length
  const visible = Number.isFinite(height) ? Math.max(3, Math.min(total, Math.floor(height / lh))) : total
  const litRow = fit.rows.findIndex((r) => lit.includes(r.line))
  const top = total > visible && litRow > 0 ? Math.min(total - visible, Math.max(0, litRow - 1)) : 0
  const masks = [
    fit.overflowX > 0 ? `linear-gradient(90deg, ${pan > 1 ? 'transparent' : '#000'} 0, #000 ${fade}px, #000 calc(100% - ${fade}px), ${pan < fit.overflowX - 1 ? 'transparent' : '#000'} 100%)` : null,
    total > visible ? `linear-gradient(180deg, ${top > 0 ? 'transparent' : '#000'} 0, #000 ${lh * 0.8}px, #000 calc(100% - ${lh * 0.8}px), ${top + visible < total ? 'transparent' : '#000'} 100%)` : null,
  ].filter((m): m is string => m !== null)
  const mask = masks.length ? masks.join(', ') : undefined
  return (
    <div style={{ background: colors.code, borderRadius: u * 1.2, padding: `${u * 1.4}px ${u * FILM_CODE.padX}px`, flexShrink: 0 }}>
      <div style={{ fontFamily: mono, fontSize: u * 1.9, color: colors.dim, marginBottom: u * 0.6 }}>
        {block.lang ?? output}
      </div>
      <div style={{ overflow: 'hidden', height: visible * lh, WebkitMaskImage: mask, maskImage: mask, WebkitMaskComposite: masks.length > 1 ? 'source-in' : undefined, maskComposite: masks.length > 1 ? 'intersect' : undefined }}>
        <div style={{ transform: `translateY(${-top * lh}px)` }}>
        {fit.rows.map((row, i) => {
          const hot = lit.includes(row.line)
          return (
            <div
              key={i}
              style={{
                fontFamily: mono,
                fontSize: fit.size,
                lineHeight: `${lh}px`,
                height: lh,
                // Пробелы в коде значимы (отступы, столбцы таблицы): ряды уже разложены fitCode, браузер их не переносит.
                whiteSpace: 'pre',
                fontVariantLigatures: 'none',
                // Подсвеченная строка — полоса и жирнее; остальные, когда подсветка есть, тише: глаз идёт к нужной.
                background: hot ? 'rgba(227, 182, 95, 0.26)' : 'transparent',
                borderLeft: `${u * 0.5}px solid ${hot ? colors.accent : 'transparent'}`,
                paddingLeft: u * (FILM_CODE.rowPad - 0.5),
                fontWeight: hot ? 600 : 400,
                opacity: lit.length === 0 || hot ? LINE_OPACITY.current : LINE_OPACITY.seen,
                position: 'relative',
              }}
            >
              {row.first ? null : <span style={{ position: 'absolute', left: -u * 0.2, color: colors.dim, fontSize: fit.size * 0.7, lineHeight: `${fit.size * LINE}px` }}>↪</span>}
              <span style={{ display: 'inline-block', transform: `translateX(${-pan}px)` }}>{row.text === '' ? ' ' : row.text}</span>
            </div>
          )
        })}
        </div>
      </div>
    </div>
  )
}

/**
 * Блоки кода сцены. Ширину и высоту колонки меряем после отрисовки (useLayoutEffect успевает до снимка кадра) и
 * раскладываем код под них. Высоты не хватило и на пороге читаемости — низ обрезается с затуханием, а не мельчит
 * шрифт: мелкий код на телефоне всё равно не прочесть.
 */
function CodeColumn({ scene, output, u, wide, flex, reserve }: { scene: FilmScene; output: string; u: number; wide: boolean; flex: string; reserve: number }) {
  const box = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState<{ w: number; h: number } | null>(null)
  const [clipped, setClipped] = useState(false)
  useLayoutEffect(() => {
    const el = box.current
    if (el === null) return
    // Под схемой колонка высотой по содержимому: её предел — тело кадра без места, оставленного схеме (`reserve`).
    const h = flex === '1 1 0' ? el.clientHeight : (el.parentElement?.clientHeight ?? 0) - reserve
    if (size === null || size.w !== el.clientWidth || size.h !== h) setSize({ w: el.clientWidth, h })
    else if (!clipped && el.scrollHeight > el.clientHeight + 1) setClipped(true)
  })
  const n = scene.code.length
  // Высота на блок: вся колонка поровну, минус подпись языка и поля карточки.
  const blockHeight = size === null ? Infinity : (size.h - (n - 1) * u * 1.4) / n - u * 5.5

  return (
    <div
      ref={box}
      style={{
        flex,
        minHeight: 0,
        minWidth: 0,
        overflow: 'hidden',
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: u * 1.4,
      }}
    >
      {size !== null
        ? scene.code.map((block, i) => (
            <Code key={i} block={block} illustration={scene.illustration} output={output} u={u} wide={wide} width={size.w} height={blockHeight} frames={scene.captions.at(-1)?.to ?? scene.durationInFrames} />
          ))
        : null}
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
  // Код с длинной строкой или таблицей в 16:9 встаёт под схему на всю ширину: полкадра его не вмещают (codefit.ts).
  const column = filmCodeColumn(scene.code.map((b) => b.text.split('\n')), width - safe.left - safe.right, u, wide, scene.art.length > 0)
  const row = wide && !column.stacked

  return (
    <AbsoluteFill style={{ background: colors.background, color: colors.text, fontFamily: sans }}>
      {scene.audio !== null ? <Audio src={staticFile(scene.audio)} /> : null}
      <div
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
            flexDirection: row || bricks.length > 0 && wide ? 'row' : 'column',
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
                minHeight: row ? 0 : u * (wide ? 20 : 30),
                minWidth: 0,
                position: 'relative',
              }}
            >
              <ArtView beats={scene.art} frame={frame} duration={scene.durationInFrames} u={u} palette={colors} />
            </div>
          ) : null}
          {hasCode ? <CodeColumn scene={scene} output={props.labels.output} u={u} wide={wide} flex={row ? '1 1 0' : '0 1 auto'} reserve={scene.art.length > 0 ? u * ((wide ? 20 : 30) + 2) : 0} /> : null}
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
