import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { useLocation } from 'react-router'
import { pipelineById, usePipelines } from '@/entities/pipeline/model/store'
import { repeatPath } from '@/entities/pipeline/lib/media'
import { setStar } from '@/entities/run/model/store'
import { useTasks } from '@/entities/task/model/store'
import { originalUrl } from '@/shared/api'
import { useLayer } from '@/shared/lib/useLayer'
import { IconClose, IconStar } from '@/shared/ui/icons'
import { trapTab } from '@/shared/lib/focus'
import { actionKey, downloadName, escLayer, keyOf, move, ORIGINAL, whereText, type LbKey } from '../lib/nav'
import { comfyInfo, factRows, nextTasks, stepInfo } from '../lib/stepInfo'
import { useLightbox, type LbCandidate, type LbFile } from '../model/store'
import { useComfyMeta } from '../model/useComfyMeta'
import { useSize } from '../model/useSize'
import { useStep } from '../model/useStep'
import { STEP, useZoom } from '../model/useZoom'
import { InfoPanel, isLong } from './InfoPanel'
import { Stage, WipeButton } from './Stage'
import { Thumbs } from './Thumbs'

const round = 'grid size-[var(--ctl)] shrink-0 cursor-pointer place-items-center rounded-full border border-white/20 bg-black/60 text-white hover:bg-black/85'
const COMFY = 'fs:comfy/'
const narrow = () => !matchMedia('(min-width: 1024px)').matches

/** Просмотр на весь экран: слева картинка, справа — что это, чем сделано и что дальше. */
export function Lightbox() {
  const { files, pos, isOpen } = useLightbox()
  const file = files[pos.file]
  const cand = file?.candidates[pos.cand]
  return isOpen && file && cand ? <Viewer file={file} cand={cand} /> : null
}

/** Отметка «лучший»: в просмотре видна сразу, в ленту и историю её кладёт `setStar`; сервер отказал — вернётся как было. */
async function flipStar() {
  const { files, pos } = useLightbox.getState()
  const star = files[pos.file]?.candidates[pos.cand]?.star
  if (!star) return
  const show = (starred: boolean) => useLightbox.setState((s) => ({ files: s.files.map((f) => ({ ...f, candidates: f.candidates.map((x) => (x.star?.runId === star.runId && x.star.seq === star.seq ? { ...x, star: { ...x.star, starred } } : x)) })) }))
  show(!star.starred)
  show(await setStar(star.runId, star.seq, !star.starred))
}

/**
 * ← → варианты, ↑ ↓ файлы, пробел (держать) — оригинал, C — «до / после», F — отметка, + − 0 1 — масштаб, Esc — по одному
 * слою. На узком экране касание прячет панели, смахивание листает, щипок приближает, сведения выезжают снизу. Вокруг
 * картинки темно в обеих темах.
 */
function Viewer({ file, cand }: { file: LbFile; cand: LbCandidate }) {
  const { files, pos, close: shut, setPos } = useLightbox()
  const close = useLayer(shut)
  const here = useLocation().pathname
  const [hold, setHold] = useState(false)
  const [wipe, setWipe] = useState(false)
  const [help, setHelp] = useState(false)
  const [sheet, setSheet] = useState(false)
  const [text, setText] = useState<string | null>(null)
  const [chrome, setChrome] = useState(true)
  const root = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  const more = useRef<HTMLButtonElement>(null)
  const leaving = useRef(false) // уходим по ссылке: возвращать фокус на прежнюю страницу незачем

  const pipelines = usePipelines((s) => s.pipelines)
  const { tasks, load: loadTasks } = useTasks()
  useEffect(() => { void loadTasks() }, [loadTasks])

  const found = useStep(cand)
  const pipeline = found ? pipelineById(pipelines, found.run.pipelineId) : undefined
  // Файл самого ComfyUI: шага у него нет, а о модели и сиде говорит граф внутри файла.
  const alien = !found && cand.id === file.name && file.name.startsWith(COMFY) && (cand.kind === 'image' || cand.kind === 'video') ? { item: file.name, kind: cand.kind } : null
  const meta = useComfyMeta(alien?.item ?? null)
  const info = useMemo(
    () => (found ? stepInfo(found.run, found.step, pipeline, tasks) : alien ? comfyInfo(alien.item.slice(COMFY.length), alien.kind, meta) : null),
    [found, pipeline, tasks, alien?.item, alien?.kind, meta],
  )
  const next = useMemo(() => nextTasks(tasks, pipelines, info?.file ?? null), [tasks, pipelines, info])

  // «До»: оригинал из того же списка, а если его там нет (лента «только отмеченные») — исходник шага.
  const isOrig = cand.id === ORIGINAL
  const listed = file.candidates.find((c) => c.id === ORIGINAL)
  const before = isOrig ? null : listed ?? (info?.source ? { url: originalUrl(info.source), path: null } : null)
  const own = useSize(cand.url, cand.kind)
  const old = useSize(before?.url ?? null, cand.kind)
  const size = cand.media?.width && cand.media.height ? { width: cand.media.width, height: cand.media.height } : own
  const canWipe = !!before && cand.kind === 'image'
  const wiping = wipe && canWipe
  const zoom = useZoom({ size, still: cand.kind === 'image', file: pos.file, biggest: Math.max(size?.width ?? 0, ...file.candidates.map((c) => c.media?.width ?? 0)) })

  const result = found?.step.result ?? null
  const facts = factRows({
    media: { ...(result ?? cand.media), kind: cand.kind, width: size?.width ?? null, height: size?.height ?? null }, before: old,
    gpuSeconds: result ? result.gpuSeconds : cand.gpuSeconds ?? null, wallSeconds: result?.wallSeconds ?? null, doneAt: found?.step.updatedAt ?? null,
  })
  // Вход с этого ПК уже знает своё место: «fs:<корень>/<путь>». У загруженного места для человека нет.
  const path = cand.path || (isOrig && file.name.startsWith('fs:') ? file.name.slice(3) : null)
  const runId = found?.run.id ?? cand.star?.runId ?? null
  // Повторяют то, на что смотрят: одну картинку, а не весь прогон из ста. У оригинала шага нет — тогда прогон целиком.
  const repeat = runId && !found?.run.command ? repeatPath(runId, found?.step.seq ?? cand.star?.seq) : null
  const source = info?.source ?? (isOrig && file.candidates.length > 1 ? file.name : null)
  const all = source ? `/compare/file/${encodeURIComponent(source)}` : null
  const place = whereText(files, pos)
  const where = isOrig ? place : [cand.label, place].filter(Boolean).join(' · ')
  const textOpen = !!info?.texts.some((t) => t.label === text && isLong(t.text))

  const go = useCallback((k: LbKey) => { const s = useLightbox.getState(); setPos(move(s.pos, s.files, k)) }, [setPos])
  const hideSheet = () => { setSheet(false); more.current?.focus() }
  const toFile = (k: 'up' | 'down') => (move(pos, files, k).file === pos.file ? null : () => go(k))

  // Клавиши слушаем один раз, а смотрим на то, что на экране сейчас.
  const now = useRef({ help, text: textOpen, sheet, zoom: !zoom.fitted, wipe: wiping, canWipe })
  now.current = { help, text: textOpen, sheet, zoom: !zoom.fitted, wipe: wiping, canWipe }
  const { by, fit, full } = zoom
  useEffect(() => {
    let tabbed = false // до кнопки дошли клавишей Tab: тогда пробел нажимает её, а не показывает оригинал
    const down = (e: KeyboardEvent) => {
      if (e.key === 'Tab') { tabbed = true; trapTab(e, root.current!); return }
      if (e.key === 'Escape') {
        const top = escLayer({ ...now.current, sheet: now.current.sheet && narrow() })
        if (!top) return // слоёв нет — просмотр закроет useLayer
        e.preventDefault()
        if (top === 'help') setHelp(false)
        else if (top === 'text') setText(null)
        else if (top === 'sheet') hideSheet()
        else if (top === 'zoom') fit()
        else setWipe(false)
        return
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return // Ctrl+C — это «скопировать», а не «до / после»
      // Под просмотром может лежать окно сравнения. У него на эти же клавиши свои дела, и меняло бы оно стороны вслепую.
      e.stopPropagation()
      const k = keyOf(e.key)
      if (k) { e.preventDefault(); go(k); return }
      if (e.key === ' ') {
        if (tabbed && document.activeElement?.closest('button')) return
        e.preventDefault()
        if (!e.repeat) setHold(true)
        return
      }
      const act = actionKey(e.key)
      if (!act) return
      e.preventDefault()
      if (act === 'in') by(STEP) // держат — приближаем дальше
      else if (act === 'out') by(1 / STEP)
      else if (e.repeat) return
      else if (act === 'fit') fit()
      else if (act === 'full') full()
      else if (act === 'star') void flipStar()
      else if (now.current.canWipe) setWipe((v) => !v)
    }
    const up = (e: KeyboardEvent) => { if (e.key === ' ') setHold(false) }
    const release = () => setHold(false) // ушли в другое окно с зажатым пробелом — «отпускания» не будет
    const mouse = () => { tabbed = false }
    // На погружении: Esc разбираем раньше, чем useLayer закроет весь просмотр.
    window.addEventListener('keydown', down, true)
    window.addEventListener('keyup', up)
    window.addEventListener('blur', release)
    window.addEventListener('pointerdown', mouse, true)
    return () => { window.removeEventListener('keydown', down, true); window.removeEventListener('keyup', up); window.removeEventListener('blur', release); window.removeEventListener('pointerdown', mouse, true) }
  }, [go, by, fit, full])

  useEffect(() => {
    const back = document.activeElement as HTMLElement | null
    root.current?.focus({ preventScroll: true })
    return () => { if (!leaving.current && back?.isConnected) back.focus({ preventScroll: true }) }
  }, [])
  useEffect(() => { if (sheet) panel.current?.focus({ preventScroll: true }) }, [sheet])

  // Соседние картинки подгружаем заранее: листать надо без паузы.
  useEffect(() => {
    for (const k of ['left', 'right', 'up', 'down'] as const) {
      const p = move(pos, files, k)
      const u = files[p.file]?.candidates[p.cand]
      if (u && u.kind === 'image') new Image().src = u.url
    }
  }, [pos, files])

  /** Переход по ссылке: она встаёт в истории на место просмотра, поэтому «назад» вернёт сразу на прежнюю страницу. */
  const leave = (e: MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return // в новой вкладке — просмотр остаётся
    leaving.current = true
    shut()
    window.scrollTo({ top: 0 })
  }

  const bars = chrome ? '' : 'pointer-events-none opacity-0'
  const starred = !!cand.star?.starred
  const keys: Array<[string, string]> = [['← →', 'другой вариант'], ...(files.length > 1 ? [['↑ ↓', 'другой файл'] as [string, string]] : []), ...(before ? [['Пробел', 'держать — оригинал'] as [string, string]] : []), ...(canWipe ? [['C', 'до / после'] as [string, string]] : []), ...(cand.star ? [['F', 'отметить'] as [string, string]] : []), ...(zoom.can ? [['+ −', 'ближе, дальше — или колесо'], ['0', 'вписать'], ['1', '100%; двойной щелчок — ближе']] as Array<[string, string]> : []), ['Esc', zoom.fitted ? 'закрыть' : 'вписать']]

  return (
    <div ref={root} tabIndex={-1} role="dialog" aria-modal="true" aria-label={`Просмотр: ${file.title}`} className="fixed inset-0 z-[60] overflow-hidden bg-stage text-white outline-none">
      <Stage
        title={file.title} cand={cand} before={before} zoom={zoom} hold={hold} wipe={wiping} chrome={chrome}
        prev={pos.cand > 0} next={pos.cand < file.candidates.length - 1}
        go={go} onWipe={() => setWipe((v) => !v)} onMiss={close} onTap={() => setChrome((v) => !v)}
      />

      {/* Подсказка по клавишам: только там, где есть клавиатура, — на компьютере */}
      <div className="absolute bottom-3 right-[388px] z-10 max-lg:hidden">
        {help && (
          <dl className="pop absolute bottom-full right-0 mb-2 grid w-max grid-cols-[auto_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2.5 text-[12px] text-ink">
            {keys.map(([k, what]) => <div key={k} className="contents"><dt className="flex justify-end"><kbd className="kbd">{k}</kbd></dt><dd className="m-0">{what}</dd></div>)}
          </dl>
        )}
        <button type="button" aria-label="Клавиши просмотра" title="Клавиши" aria-expanded={help} onClick={() => setHelp((v) => !v)} className={`${round} text-[14px] font-semibold`}>?</button>
      </div>

      {/* Узкий экран: имя и крестик сверху, варианты и кнопки под большим пальцем */}
      <div className={`absolute inset-x-0 top-0 flex items-center gap-2 bg-gradient-to-b from-black/85 to-transparent px-3 pb-6 transition-opacity lg:hidden ${bars}`} style={{ paddingTop: 'max(0.5rem, env(safe-area-inset-top, 0px))' }} inert={!chrome}>
        <div className="min-w-0 flex-1">
          <div className="truncate font-medium">{file.title}</div>
          <div className="num truncate text-[12px] text-white/70">{where}</div>
        </div>
        {cand.star && <button type="button" aria-pressed={starred} aria-label={starred ? 'Отмечено' : 'Отметить'} onClick={() => void flipStar()} className={`${round} ${starred ? '!text-[#e6b84d]' : ''}`}><IconStar filled={starred} size={18} /></button>}
        <button type="button" onClick={close} aria-label="Закрыть просмотр" className={round}><IconClose size={18} /></button>
      </div>
      <div className={`absolute inset-x-0 bottom-0 flex flex-col gap-3 bg-gradient-to-t from-black/90 to-transparent px-3 pt-8 transition-opacity lg:hidden ${bars}`} style={{ paddingBottom: 'max(0.75rem, env(safe-area-inset-bottom, 0px))' }} inert={!chrome || sheet}>
        {/* Телефон лежит на боку: высоты мало, её отдаём картинке — варианты листают стрелки и палец */}
        {file.candidates.length > 1 && <div className="[@media(max-height:520px)]:hidden"><Thumbs strip list={file.candidates} at={pos.cand} onPick={(i) => setPos({ file: pos.file, cand: i })} /></div>}
        <div className="flex justify-center gap-2">
          {canWipe && <WipeButton on={wiping} onClick={() => setWipe((v) => !v)} />}
          <button ref={more} type="button" onClick={() => setSheet(true)} aria-expanded={sheet} className="inline-flex min-h-[var(--ctl)] cursor-pointer items-center rounded-full border border-white/25 bg-black/65 px-5 text-[13px] font-medium text-white">Подробнее</button>
        </div>
      </div>
      {sheet && <div aria-hidden onClick={hideSheet} className="absolute inset-0 z-10 bg-black/55 lg:hidden" />}

      <InfoPanel
        ref={panel} file={file} cand={cand} at={pos.cand} where={where} info={info} facts={facts} path={path} next={next}
        download={{ url: cand.url, name: downloadName(cand.path, file.title, cand.url) }}
        runPath={runId && here !== `/runs/${runId}` ? `/runs/${runId}` : null} repeat={repeat} comparePath={all && here !== all ? all : null}
        sheet={sheet} openText={text} onText={setText} onPick={(i) => setPos({ file: pos.file, cand: i })}
        onFile={files.length > 1 ? { up: toFile('up'), down: toFile('down') } : null}
        onStar={cand.star ? () => void flipStar() : null} onClose={close} onHide={hideSheet} onLeave={leave}
      />
    </div>
  )
}
