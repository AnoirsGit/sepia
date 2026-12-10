// Кадр на месте иллюстрации: схема, этажи, карточки, чек-лист, два окна, дерево, вопрос или картинка.
// Виды и их поля — `Art` в contract.ts. Всё движение — от номера кадра: элементы бита проявляются по одному
// за первую половину бита, место под них занято с начала, поэтому кадр не прыгает.
// Размер: бит рисуется в своём естественном размере и масштабируется целиком (scale) под коробку: не влез —
// уменьшается, а не режется (схема с обрезанной стрелкой хуже маленькой); мал — растёт, но не больше MAX_UP.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { cancelRender, continueRender, delayRender, Easing, Img, interpolate, staticFile } from 'remotion'
import type { Art, ArtItem, ArtPanel, ArtTone } from '../contract.ts'

/** Цвета кадра приходят из Film.tsx — один набор на весь ролик. */
export interface ArtPalette {
  background: string
  text: string
  dim: string
  accent: string
  card: string
  code: string
}

// Смысловые цвета: зелёный «так», красный «не так». Приглушены под тёплую тёмную палитру ролика.
const OK = '#8fc77e'
const FAIL = '#e5786a'
const mono = 'monospace'

const FADE = 8 // кадров на проявление одного элемента
const BEAT_FADE = 8 // кадров на смену бита
const MAX_UP = 1.5 // крупнее схема выглядит плакатом, а не кадром

interface Ctx {
  u: number
  p: ArtPalette
  frame: number // кадр от начала бита
  length: number // длина бита в кадрах
}

function toneColor(tone: ArtTone | undefined, p: ArtPalette): string {
  if (tone === 'ok') return OK
  if (tone === 'fail') return FAIL
  if (tone === 'muted') return p.dim
  if (tone === 'accent') return p.accent
  return p.text
}

/** Прозрачность i-го из n элементов: появляются по очереди за первую половину бита. */
function reveal(i: number, n: number, c: Ctx): number {
  const start = n <= 1 ? 0 : (i / n) * c.length * 0.5
  return interpolate(c.frame, [start, start + FADE], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
}

/** Текст урока: кусок в `обратных кавычках` — кодом, без самих кавычек. */
function Txt({ text, c, codeColor }: { text: string; c: Ctx; codeColor?: string }) {
  return (
    <>
      {text.split('`').map((piece, i) =>
        i % 2 === 1 ? (
          // Кусок кода не рвём посреди: `tsc --noEmit` на двух строках читается как две команды.
          <span key={i} style={{ fontFamily: mono, color: codeColor ?? c.p.accent, whiteSpace: 'nowrap' }}>
            {piece}
          </span>
        ) : (
          piece
        ),
      )}
    </>
  )
}

function Mark({ tone, c, size }: { tone: ArtTone | undefined; c: Ctx; size: number }) {
  if (tone !== 'ok' && tone !== 'fail' && tone !== 'muted') return null
  const sign = tone === 'ok' ? '✓' : tone === 'fail' ? '✗' : '?'
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        borderRadius: size / 2,
        background: toneColor(tone, c.p),
        color: c.p.background,
        fontWeight: 800,
        fontSize: size * 0.62,
        flexShrink: 0,
      }}
    >
      {sign}
    </span>
  )
}

function Arrow({ c, down = false }: { c: Ctx; down?: boolean }) {
  const long = c.u * 6
  const thick = c.u * 0.45
  const head = c.u * 1.4
  const w = down ? head * 2 : long
  const h = down ? long : head * 2
  return (
    <svg width={w} height={h} style={{ flexShrink: 0 }}>
      {down ? (
        <>
          <line x1={w / 2} y1={0} x2={w / 2} y2={h - head} stroke={c.p.dim} strokeWidth={thick} />
          <polygon points={`${w / 2 - head},${h - head * 1.3} ${w / 2 + head},${h - head * 1.3} ${w / 2},${h}`} fill={c.p.dim} />
        </>
      ) : (
        <>
          <line x1={0} y1={h / 2} x2={w - head} y2={h / 2} stroke={c.p.dim} strokeWidth={thick} />
          <polygon points={`${w - head * 1.3},${h / 2 - head} ${w - head * 1.3},${h / 2 + head} ${w},${h / 2}`} fill={c.p.dim} />
        </>
      )}
    </svg>
  )
}

function Box({ item, c, strong = false, style }: { item: ArtItem; c: Ctx; strong?: boolean; style?: CSSProperties }) {
  const color = toneColor(item.tone, c.p)
  return (
    <div
      style={{
        background: c.p.card,
        border: `${c.u * 0.3}px solid ${item.tone ? color : strong ? c.p.accent : c.p.dim}`,
        borderRadius: c.u * 1.4,
        padding: `${c.u * 1.6}px ${c.u * 2.2}px`,
        textAlign: 'center',
        maxWidth: c.u * 40,
        ...style,
      }}
    >
      <div style={{ fontSize: c.u * 3.6, fontWeight: 700, lineHeight: 1.2, color: item.tone ? color : c.p.text }}>
        <Txt text={item.text} c={c} />
      </div>
      {item.note ? <div style={{ fontSize: c.u * 2.4, color: c.p.dim, marginTop: c.u * 0.6, lineHeight: 1.25 }}><Txt text={item.note} c={c} /></div> : null}
    </div>
  )
}

function Caption({ text, c, at }: { text: string | undefined; c: Ctx; at: number }) {
  if (!text) return null
  return (
    <div style={{ fontSize: c.u * 3, color: c.p.dim, textAlign: 'center', marginTop: c.u * 2.4, opacity: at, lineHeight: 1.3 }}>
      <Txt text={text} c={c} />
    </div>
  )
}

function Flow({ art, c }: { art: Extract<Art, { kind: 'flow' }>; c: Ctx }) {
  const n = art.nodes.length + (art.over ? 1 : 0) + (art.caption ? 1 : 0)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      {art.over ? (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', opacity: reveal(art.nodes.length, n, c) }}>
          <Box item={art.over} c={c} strong />
          <Arrow c={c} down />
        </div>
      ) : null}
      <div style={{ display: 'flex', alignItems: 'center', gap: c.u * 1.2 }}>
        {art.nodes.map((node, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'center', gap: c.u * 1.2, opacity: reveal(i, n, c) }}>
            {i > 0 ? <Arrow c={c} /> : null}
            <Box item={node} c={c} strong={i === art.nodes.length - 1} />
          </div>
        ))}
      </div>
      <Caption text={art.caption} c={c} at={reveal(n - 1, n, c)} />
    </div>
  )
}

function Layers({ art, c }: { art: Extract<Art, { kind: 'layers' }>; c: Ctx }) {
  const n = art.layers.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'stretch', minWidth: c.u * 52 }}>
      {art.title ? (
        <div style={{ fontSize: c.u * 3.4, fontWeight: 700, marginBottom: c.u * 1.2, textAlign: 'center' }}>
          <Txt text={art.title} c={c} />
        </div>
      ) : null}
      <div style={{ border: `${c.u * 0.3}px solid ${c.p.dim}`, borderRadius: c.u * 1.6, padding: c.u * 1.2, display: 'flex', flexDirection: 'column', gap: c.u * 1 }}>
        {art.layers.map((layer, i) => (
          <div
            key={i}
            style={{
              opacity: reveal(i, n, c),
              background: c.p.card,
              borderLeft: `${c.u * 0.8}px solid ${toneColor(layer.tone ?? 'accent', c.p)}`,
              borderRadius: c.u * 1,
              padding: `${c.u * 1.4}px ${c.u * 2}px`,
              display: 'flex',
              alignItems: 'baseline',
              justifyContent: 'space-between',
              gap: c.u * 3,
            }}
          >
            <span style={{ fontSize: c.u * 3.6, fontWeight: 700 }}>
              <Txt text={layer.text} c={c} />
            </span>
            {layer.note ? (
              <span style={{ fontSize: c.u * 2.6, color: c.p.dim, textAlign: 'right' }}>
                <Txt text={layer.note} c={c} />
              </span>
            ) : null}
          </div>
        ))}
      </div>
      <Caption text={art.caption} c={c} at={reveal(n - 1, n, c)} />
    </div>
  )
}

function Cards({ art, c }: { art: Extract<Art, { kind: 'cards' }>; c: Ctx }) {
  const n = art.cards.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ display: 'flex', flexDirection: art.stack ? 'column' : 'row', gap: c.u * 2, alignItems: 'stretch', justifyContent: 'center' }}>
        {art.cards.map((card, i) => (
          <div
            key={i}
            style={{
              opacity: reveal(i, n, c),
              // Ширину задаёт заголовок в одну строку (имя файла не рвём посреди); пояснение под ним переносится и
              // карточку не раздувает (width 0 + minWidth 100%).
              minWidth: art.stack ? c.u * 70 : c.u * 27,
              flex: '0 0 auto',
              background: c.p.card,
              border: `${c.u * 0.3}px solid ${card.tone ? toneColor(card.tone, c.p) : c.p.dim}`,
              borderRadius: c.u * 1.6,
              padding: c.u * 2.2,
              display: 'flex',
              flexDirection: 'column',
              gap: c.u * 1,
              position: 'relative',
            }}
          >
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: c.u * 1 }}>
              <div style={{ fontSize: c.u * 3.8, fontWeight: 700, lineHeight: 1.15, whiteSpace: 'nowrap' }}>
                <Txt text={card.text} c={c} />
              </div>
              <Mark tone={card.tone} c={c} size={c.u * 4.2} />
            </div>
            {card.note ? (
              <div style={{ fontSize: c.u * 2.8, color: c.p.dim, lineHeight: 1.3, width: 0, minWidth: '100%' }}>
                <Txt text={card.note} c={c} />
              </div>
            ) : null}
          </div>
        ))}
      </div>
      <Caption text={art.caption} c={c} at={reveal(n - 1, n, c)} />
    </div>
  )
}

function Checklist({ art, c }: { art: Extract<Art, { kind: 'checklist' }>; c: Ctx }) {
  const n = art.rows.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: c.u * 56 }}>
      {art.title ? (
        <div style={{ fontSize: c.u * 2.6, color: c.p.dim, marginBottom: c.u * 1, textTransform: 'uppercase', letterSpacing: c.u * 0.1, display: 'flex', justifyContent: 'space-between' }}>
          {art.title.split('|').map((part, i) => (
            <span key={i}>{part.trim()}</span>
          ))}
        </div>
      ) : null}
      {art.rows.map((row, i) => {
        const color = toneColor(row.tone, c.p)
        return (
          <div
            key={i}
            style={{
              opacity: reveal(i, n, c),
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              gap: c.u * 4,
              padding: `${c.u * 1.3}px ${c.u * 1}px`,
              borderTop: `${c.u * 0.15}px solid ${c.p.card}`,
            }}
          >
            <span style={{ fontSize: c.u * 3.8, fontWeight: 600, textDecoration: row.tone === 'fail' ? 'line-through' : 'none', textDecorationColor: FAIL, color: row.tone === 'fail' ? FAIL : c.p.text }}>
              <Txt text={row.text} c={c} codeColor={row.tone === 'fail' ? FAIL : undefined} />
            </span>
            <span style={{ display: 'flex', alignItems: 'center', gap: c.u * 1, fontSize: c.u * 3.4, fontWeight: 700, color }}>
              <Mark tone={row.tone} c={c} size={c.u * 4} />
              <Txt text={row.value} c={c} />
            </span>
          </div>
        )
      })}
      <Caption text={art.caption} c={c} at={reveal(n - 1, n, c)} />
    </div>
  )
}

function Panel({ panel, c, at }: { panel: ArtPanel; c: Ctx; at: (k: number) => number }) {
  return (
    <div style={{ width: c.u * 40, height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', background: c.p.code, borderRadius: c.u * 1.4, overflow: 'hidden', border: `${c.u * 0.2}px solid ${c.p.card}` }}>
      <div style={{ background: c.p.card, padding: `${c.u * 0.9}px ${c.u * 1.6}px`, display: 'flex', alignItems: 'center', gap: c.u * 0.8 }}>
        {[0, 1, 2].map((k) => (
          <span key={k} style={{ width: c.u * 1.2, height: c.u * 1.2, borderRadius: c.u, background: c.p.dim, opacity: 0.5 }} />
        ))}
        <span style={{ marginLeft: c.u * 1, fontSize: c.u * 2.6, color: c.p.dim }}>
          <Txt text={panel.title} c={c} />
        </span>
      </div>
      <div style={{ flex: '1 0 auto', padding: `${c.u * 1.6}px ${c.u * 2}px`, display: 'flex', flexDirection: 'column', gap: c.u * 0.8 }}>
        {panel.lines.map((line, i) => (
          <div key={i} style={{ opacity: at(i), fontFamily: mono, fontSize: c.u * 2.8, lineHeight: 1.3, color: toneColor(line.tone, c.p), whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
            {line.text.replaceAll('`', '')}
            {line.note ? <div style={{ fontFamily: 'sans-serif', fontSize: c.u * 2.3, color: c.p.dim }}>{line.note.replaceAll('`', '')}</div> : null}
          </div>
        ))}
      </div>
      {panel.verdict ? (
        <div
          style={{
            opacity: at(panel.lines.length),
            margin: `0 ${c.u * 2}px ${c.u * 1.8}px`,
            padding: `${c.u * 0.9}px ${c.u * 1.4}px`,
            borderRadius: c.u * 1,
            background: toneColor(panel.verdict.tone ?? 'accent', c.p),
            color: c.p.background,
            fontWeight: 700,
            fontSize: c.u * 3,
            display: 'flex',
            alignItems: 'center',
            gap: c.u * 1,
          }}
        >
          <Txt text={panel.verdict.text} c={c} codeColor={c.p.background} />
        </div>
      ) : null}
    </div>
  )
}

function Compare({ art, c }: { art: Extract<Art, { kind: 'compare' }>; c: Ctx }) {
  // Окна раскрываются по очереди: сначала все строки первого, потом второго — глаз идёт слева направо.
  const sizes = art.panels.map((p) => p.lines.length + (p.verdict ? 1 : 0))
  const total = sizes.reduce((a, b) => a + b, 0) + (art.caption ? 1 : 0)
  let offset = 0
  const starts = sizes.map((s) => ((offset += s), offset - s))
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
      <div style={{ display: 'flex', alignItems: 'stretch', gap: c.u * 2 }}>
        {art.panels.map((panel, i) => (
          <div key={i} style={{ display: 'flex', alignItems: 'stretch', gap: c.u * 2 }}>
            {i > 0 && art.between ? (
              <div style={{ writingMode: 'vertical-rl', transform: 'rotate(180deg)', textAlign: 'center', fontSize: c.u * 2.6, color: c.p.accent, letterSpacing: c.u * 0.1 }}>
                <Txt text={art.between} c={c} />
              </div>
            ) : null}
            <Panel panel={panel} c={c} at={(k) => reveal(starts[i] + k, total, c)} />
          </div>
        ))}
      </div>
      <Caption text={art.caption} c={c} at={reveal(total - 1, total, c)} />
    </div>
  )
}

function Tree({ art, c }: { art: Extract<Art, { kind: 'tree' }>; c: Ctx }) {
  const n = art.entries.length
  return (
    <div style={{ display: 'flex', flexDirection: 'column', minWidth: c.u * 46 }}>
      {art.title ? <div style={{ fontSize: c.u * 2.6, color: c.p.dim, marginBottom: c.u * 1, textTransform: 'uppercase', letterSpacing: c.u * 0.1 }}><Txt text={art.title} c={c} /></div> : null}
      <div style={{ background: c.p.code, borderRadius: c.u * 1.4, padding: `${c.u * 1.8}px ${c.u * 2.4}px`, display: 'flex', flexDirection: 'column', gap: c.u * 0.7 }}>
        {art.entries.map((entry, i) => {
          const depth = (entry.text.match(/^ */)?.[0].length ?? 0) / 2
          const name = entry.text.trim().replaceAll('`', '')
          const folder = name.endsWith('/')
          return (
            <div key={i} style={{ opacity: reveal(i, n, c), display: 'flex', alignItems: 'baseline', gap: c.u * 2, paddingLeft: depth * c.u * 3.6 }}>
              <span style={{ fontFamily: mono, fontSize: c.u * 3.3, color: entry.tone ? toneColor(entry.tone, c.p) : folder ? c.p.accent : c.p.text, textDecoration: entry.tone === 'fail' ? 'line-through' : 'none' }}>
                {depth > 0 ? '└ ' : ''}
                {name}
              </span>
              {entry.note ? <span style={{ fontSize: c.u * 2.5, color: c.p.dim }}>← <Txt text={entry.note} c={c} /></span> : null}
            </div>
          )
        })}
      </div>
      <Caption text={art.caption} c={c} at={reveal(n - 1, n, c)} />
    </div>
  )
}

function Question({ art, c }: { art: Extract<Art, { kind: 'question' }>; c: Ctx }) {
  // Ответ — во второй половине бита: сначала зритель успевает ответить сам.
  const answerAt = interpolate(c.frame, [c.length * 0.5, c.length * 0.5 + FADE], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' })
  return (
    <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: c.u * 3, maxWidth: c.u * 90 }}>
      <div style={{ fontSize: c.u * 6, color: c.p.accent, fontWeight: 800, lineHeight: 1 }}>?</div>
      <div style={{ fontSize: c.u * 5, fontWeight: 700, lineHeight: 1.2, textAlign: 'center' }}>
        <Txt text={art.text} c={c} />
      </div>
      {art.answer ? (
        <div style={{ opacity: answerAt, fontSize: c.u * 7, fontWeight: 800, color: toneColor(art.tone ?? 'accent', c.p), textAlign: 'center', lineHeight: 1.1 }}>
          <Txt text={art.answer} c={c} />
        </div>
      ) : null}
    </div>
  )
}

function Terms({ art, c }: { art: Extract<Art, { kind: 'terms' }>; c: Ctx }) {
  const n = art.terms.length
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: c.u * 2, justifyContent: 'center', alignItems: 'center', maxWidth: c.u * 100 }}>
      {art.terms.map((term, i) => (
        <span
          key={i}
          style={{
            opacity: reveal(i, n, c),
            fontFamily: mono,
            fontSize: c.u * (i === 0 ? 5.2 : 3.8),
            color: i === 0 ? c.p.accent : c.p.text,
            background: c.p.code,
            borderRadius: c.u * 1.2,
            padding: `${c.u * 1}px ${c.u * 2}px`,
          }}
        >
          {term}
        </span>
      ))}
    </div>
  )
}

// Камера по картинке: медленный наезд, панорама, отъезд, панорама обратно — по очереди от номера сцены, чтобы соседние
// сцены не двигались одинаково. Числа — из lantern (video/src/art.tsx): заметно, но не укачивает.
const MOVES = [
  { s: [1.04, 1.16], x: [0, 0], y: [0, -1.5] },
  { s: [1.12, 1.14], x: [-3, 3], y: [0, 0] },
  { s: [1.18, 1.06], x: [0, 0], y: [-1, 0.5] },
  { s: [1.12, 1.14], x: [3, -3], y: [0.5, -0.5] },
] as const
const PARALLAX = 0.016 // сила параллакса — доля ширины картинки: больше — на краях предметов тянется «резина»

/** SVG `<image>` и `feImage` не ждут загрузку, как `<Img>`: держим кадр, пока обе картинки не готовы, иначе он снимется пустым. */
function useLoaded(urls: string[]) {
  const [handle] = useState(() => delayRender(`картинка: ${urls.join(', ')}`))
  useEffect(() => {
    Promise.all(urls.map((u) => { const im = new Image(); im.src = u; return im.decode() }))
      .then(() => continueRender(handle))
      .catch((e) => cancelRender(e))
  }, [handle]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * 2.5D-параллакс: картинка через SVG feDisplacementMap с картой глубины (`npm run art -- … --depth`). Сила сдвига идёт
 * от +S до −S за сцену: ближнее смещается сильнее дальнего, и кажется, что камера проезжает мимо. Сдвиг непрерывный —
 * фигуры не рвутся на слои. Размер в viewBox — условный 16:9: карта растянута на ту же площадь, что и картинка.
 */
function Parallax({ id, src, depth, t }: { id: string; src: string; depth: string; t: number }) {
  useLoaded([src, depth])
  const w = 1664
  const h = 928
  const scale = w * PARALLAX * (1 - 2 * t)
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="xMidYMid slice" style={{ width: '100%', height: '100%', display: 'block' }}>
      <defs>
        <filter id={id} filterUnits="userSpaceOnUse" x={0} y={0} width={w} height={h} colorInterpolationFilters="sRGB">
          <feImage href={depth} x={0} y={0} width={w} height={h} preserveAspectRatio="none" result="d" />
          <feDisplacementMap in="SourceGraphic" in2="d" scale={scale} xChannelSelector="R" yChannelSelector="G" />
        </filter>
      </defs>
      <image href={src} x={0} y={0} width={w} height={h} preserveAspectRatio="xMidYMid slice" filter={`url(#${id})`} />
    </svg>
  )
}

/** Картинка в движении на всю коробку: камера по MOVES, с картой глубины — ещё параллакс, а панорама вдвое тише. */
export function KenBurns({ file, depth, seed, frame, length }: { file: string; depth?: string; seed: number; frame: number; length: number }) {
  const m = MOVES[Math.abs(seed) % MOVES.length]!
  const t = interpolate(frame, [0, Math.max(1, length)], [0, 1], { easing: Easing.inOut(Easing.sin), extrapolateRight: 'clamp' })
  const lerp = (r: readonly number[]) => r[0]! + (r[1]! - r[0]!) * t
  const k = depth === undefined ? 1 : 0.5
  const transform = `translate(${lerp(m.x) * k}%, ${lerp(m.y) * k}%) scale(${Math.max(1.06, lerp(m.s))})`
  const src = staticFile(file)
  return (
    <div style={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      {depth === undefined ? (
        <Img src={src} style={{ width: '100%', height: '100%', objectFit: 'cover', transform, transformOrigin: '50% 45%' }} />
      ) : (
        <div style={{ width: '100%', height: '100%', transform, transformOrigin: '50% 45%' }}>
          <Parallax id={`px-${seed}-${file.replace(/\W/g, '')}`} src={src} depth={staticFile(depth)} t={t} />
        </div>
      )}
    </div>
  )
}

/** Картинка генератора на всю коробку, камера едет; подпись — на затемнении снизу. */
function Picture({ art, c }: { art: Extract<Art, { kind: 'image' }>; c: Ctx }) {
  return (
    <div style={{ position: 'absolute', inset: 0, borderRadius: c.u * 1.6, overflow: 'hidden' }}>
      <KenBurns file={art.file} depth={art.depth} seed={art.seed ?? art.file.length} frame={c.frame} length={c.length} />
      {art.caption ? (
        <div
          style={{
            position: 'absolute',
            left: 0,
            right: 0,
            bottom: 0,
            padding: `${c.u * 6}px ${c.u * 3}px ${c.u * 2}px`,
            background: `linear-gradient(transparent, ${c.p.background})`,
            fontSize: c.u * 3.4,
            fontWeight: 600,
            textAlign: 'center',
          }}
        >
          <Txt text={art.caption} c={c} />
        </div>
      ) : null}
    </div>
  )
}

/** `#17161b` → `rgba(23, 22, 27, a)`: затемнение того же цвета, что фон кадра, — картинка уходит в него без шва. */
function shade(hex: string, a: number): string {
  const n = parseInt(hex.slice(1), 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`
}

/**
 * Картинка фоном под всей сценой (`placement: background`). Текст кадра не сжимается: схемы, код и кирпичи лежат
 * поверх на своих тёмных карточках, а картинка затемнена — сильнее со стороны текста (слева в 16:9, сверху в 9:16)
 * и по краям. Видна в просветах между карточками и даёт сцене образ и свет, не споря со словами.
 */
export function Backdrop({ file, depth, scene, frame, length, wide, palette }: { file: string; depth?: string; scene: number; frame: number; length: number; wide: boolean; palette: ArtPalette }) {
  const appear = interpolate(frame, [0, 12], [0, 1], { extrapolateRight: 'clamp' })
  const bg = (a: number) => shade(palette.background, a)
  return (
    <div style={{ position: 'absolute', inset: 0, opacity: appear }}>
      <div style={{ position: 'absolute', inset: 0, filter: 'saturate(0.85)' }}>
        <KenBurns file={file} depth={depth} seed={scene} frame={frame} length={length} />
      </div>
      <div style={{ position: 'absolute', inset: 0, background: `linear-gradient(${wide ? 90 : 180}deg, ${bg(0.86)} 0%, ${bg(0.66)} 50%, ${bg(0.48)} 100%)` }} />
      <div style={{ position: 'absolute', inset: 0, background: `radial-gradient(ellipse at 50% 50%, ${bg(0)} 40%, ${bg(0.6)} 100%)` }} />
    </div>
  )
}

function Beat({ art, c }: { art: Art; c: Ctx }): ReactNode {
  switch (art.kind) {
    case 'flow':
      return <Flow art={art} c={c} />
    case 'layers':
      return <Layers art={art} c={c} />
    case 'cards':
      return <Cards art={art} c={c} />
    case 'checklist':
      return <Checklist art={art} c={c} />
    case 'compare':
      return <Compare art={art} c={c} />
    case 'tree':
      return <Tree art={art} c={c} />
    case 'question':
      return <Question art={art} c={c} />
    case 'terms':
      return <Terms art={art} c={c} />
    case 'image':
      return <Picture art={art} c={c} />
  }
}

/**
 * Уменьшить содержимое, чтобы влезло в коробку. Меряем естественный размер (transform на раскладку не влияет) и
 * берём масштаб до отрисовки кадра: useLayoutEffect успевает до снимка, как подбор шрифта у кода в Film.tsx.
 */
function Fit({ children, deps }: { children: ReactNode; deps: unknown }) {
  const box = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [scale, setScale] = useState(1)
  useLayoutEffect(() => {
    if (!box.current || !inner.current) return
    const k = Math.min(MAX_UP, box.current.clientWidth / inner.current.offsetWidth, box.current.clientHeight / inner.current.offsetHeight)
    if (Math.abs(k - scale) > 0.01) setScale(k)
  }, [deps, scale])
  return (
    <div ref={box} style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}>
      <div ref={inner} style={{ flexShrink: 0, transform: `scale(${scale})`, transformOrigin: 'center' }}>
        {children}
      </div>
    </div>
  )
}

/** Биты сцены делят её поровну; новый бит проявляется поверх старого. */
export function ArtView({ beats, frame, duration, u, palette }: { beats: Art[]; frame: number; duration: number; u: number; palette: ArtPalette }) {
  if (beats.length === 0) return null
  const length = duration / beats.length
  const index = Math.min(beats.length - 1, Math.floor(frame / length))
  const local = frame - index * length
  const art = beats[index]
  const c: Ctx = { u, p: palette, frame: local, length }
  const opacity = index === 0 ? 1 : interpolate(local, [0, BEAT_FADE], [0, 1], { extrapolateRight: 'clamp' })
  return (
    <div style={{ position: 'absolute', inset: 0, opacity }}>
      {art.kind === 'image' ? (
        <Beat art={art} c={c} />
      ) : (
        <Fit deps={index}>
          <Beat art={art} c={c} />
        </Fit>
      )}
    </div>
  )
}
