import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import type { Pipeline, Upload } from '@contract'
import { api, errorText, originalUrl } from '@/shared/api'
import { launchRun, overBudget } from '@/features/approve-run/lib/launch'
import { usePipelines } from '@/entities/pipeline/model/store'
import { collapseGroups, entryTitle, sameGroup, variantsOf } from '@/entities/pipeline/lib/groups'
import { formatDuration } from '@/shared/lib/format'
import { IconUpload } from '@/shared/ui/icons'
import { Notice } from '@/shared/ui/Panel'
import { selectPreset, setPresetVary, stepsFormula, missingFields, rememberSave, type Draft } from '@/features/new-run/model/request'
import { useQuote } from '@/features/new-run/model/useQuote'
import { carryVariant } from '@/features/new-run/model/variants'
import { ALL, useLoras } from '@/features/new-run/model/useLoras'
import { VariantSwitch } from '@/features/new-run/ui/VariantSwitch'
import { ParamFieldList } from '@/features/new-run/ui/ParamFieldList'
import { SaveBlock } from '@/features/new-run/ui/SaveBlock'
import { compareRequests } from '../model/compare'
import { PcFilesPicker } from '@/features/pc-files/ui/PcFilesPicker'
import { mergePicked, uploadOfFile } from '@/features/fs-browser/model/paths'
import { parsePc } from '@/entities/comfy/lib/feed'
import { PRIMARY, accepts, draftFromRun, loadLast, mediaParam, needsStyle, pickedStyles, rememberLast, requestOf, withUploads } from '../model/composer'

const big = 'min-h-11 cursor-pointer rounded-lg border px-4 py-2 text-[15px] font-medium transition'
const idle = 'border-line bg-panel text-ink hover:bg-raise'
const on = 'border-accent bg-accent-soft text-accent'

/**
 * Полоса постановки сверху ленты: кинул файлы → видишь миниатюры → жмёшь, что с ними сделать → «Запустить».
 * Модель, LoRA, сила, сид, размер, папка и имя — в «⚙ тонко» со значениями по умолчанию.
 */
export function Composer({ onCreated }: { onCreated: () => void }) {
  const pipelines = usePipelines((s) => s.pipelines)
  const [params, setParams] = useSearchParams()
  const [uploads, setUploads] = useState<Upload[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [over, setOver] = useState(false)
  const [pid, setPid] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [fine, setFine] = useState(false)
  const [more, setMore] = useState(false)
  const [sending, setSending] = useState(false)
  const loraList = useLoras(ALL).list
  const input = useRef<HTMLInputElement>(null)

  const kind = uploads[0]?.kind ?? null
  const pipeline = pipelines.find((p) => p.id === pid)
  const draft = useMemo(() => (pipeline ? withUploads(pipeline, drafts[pipeline.id] ?? loadLast(pipeline), uploads) : null), [pipeline, drafts, uploads])
  const setDraft = useCallback((f: Draft | ((d: Draft) => Draft)) => {
    if (!pipeline) return
    setDrafts((all) => {
      const cur = withUploads(pipeline, all[pipeline.id] ?? loadLast(pipeline), uploads)
      const next = typeof f === 'function' ? f(cur) : f
      rememberLast(pipeline, next)
      return { ...all, [pipeline.id]: next }
    })
  }, [pipeline, uploads])

  // «Повторить с другими настройками»: ссылка ?repeat=<прогон> кладёт файлы и настройки прогона в полосу.
  const repeat = params.get('repeat')
  useEffect(() => {
    if (!repeat || !pipelines.length) return
    let dead = false
    api.getRun(repeat).then((d) => {
      const p = pipelines.find((x) => x.id === d.run.pipelineId)
      if (!p || dead) return
      const r = draftFromRun(p, d.run, originalUrl)
      setUploads(r.uploads.map((u) => ({ ...u, url: u.url || '' })))
      setDrafts((all) => ({ ...all, [p.id]: r.draft }))
      setPid(p.id); setFine(true)
      const next = new URLSearchParams(params); next.delete('repeat'); setParams(next, { replace: true })
    }, (e) => { if (!dead) setError(errorText(e)) })
    return () => { dead = true }
    // params меняем сами, повторный запуск не нужен
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [repeat, pipelines])

  // «Увеличить это» и «В sepia…» из ленты ComfyUI: ?pc=comfy/<путь>&kind=image[&pipeline=upscale] кладёт файл входом `fs:` в полосу.
  const pc = params.get('pc')
  const pcPipeline = params.get('pipeline')
  useEffect(() => {
    const f = parsePc(pc)
    if (!pc || !f || !pipelines.length) return
    const kind = params.get('kind') === 'video' ? 'video' : 'image'
    const up = uploadOfFile(f.root, f.dir, { name: f.name, kind, size: 0 }, api.fsThumbUrl)
    const all = [up]
    setUploads(all); setError(null)
    const want = pcPipeline ? pipelines.find((p) => p.id === pcPipeline) : undefined
    setPid(want && accepts(want, kind, 1) ? want.id : null)
    const next = new URLSearchParams(params); next.delete('pc'); next.delete('kind'); next.delete('pipeline'); setParams(next, { replace: true })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pc, pipelines])

  async function take(files: File[]) {
    if (!files.length) return
    setBusy(true); setError(null)
    try {
      const got = (await Promise.all(files.map((f) => api.upload(f, f.name)))).flat()
      const all = [...uploads, ...got]
      if (all.some((u) => u.kind !== all[0]!.kind)) throw new Error('Картинки и видео вместе не берём: брось что-то одно.')
      setUploads(all)
      if (pid && pipeline && !accepts(pipeline, all[0]!.kind, all.length)) setPid(null)
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
      if (input.current) input.current.value = ''
    }
  }

  // Файлы с этого ПК приходят уже готовыми «загрузками» (имя `fs:…`): те же проверки, что у настоящих загрузок.
  function addPicked(got: Upload[]) {
    setError(null)
    const all = mergePicked(uploads, got).list
    if (all.some((u) => u.kind !== all[0]!.kind)) { setError('Картинки и видео вместе не берём: брось что-то одно.'); return }
    setUploads(all)
    if (pid && pipeline && all[0] && !accepts(pipeline, all[0].kind, all.length)) setPid(null)
  }

  const options = useMemo(() => (kind ? pipelines.filter((p) => accepts(p, kind, uploads.length)) : []), [pipelines, kind, uploads.length])
  const primary = options.filter((p) => PRIMARY[p.id])
  // Группа воркфлоу, у которой один вариант уже на главной кнопке (Krea 2 → «Стили»), в «Ещё» не повторяется:
  // остальные её варианты — переключателем «Воркфлоу» внутри той же кнопки.
  const primaryGroups = new Set(primary.map((p) => p.group?.id).filter(Boolean))
  const others = collapseGroups(options.filter((p) => !PRIMARY[p.id] && !(p.group && primaryGroups.has(p.group.id)))) // группа — одним пунктом
  const variants = pipeline ? variantsOf(options, pipeline) : []
  const familyOf = useCallback((name: string) => loraList?.find((l) => l.name === name)?.family ?? pipeline?.lora?.family, [loraList, pipeline])
  const eachParam = pipeline ? mediaParam(pipeline) : undefined

  const missing = pipeline && draft ? missingFields(pipeline, draft) : []
  const req = pipeline && draft && !missing.length && !needsStyle(pipeline, draft) ? requestOf(pipeline, draft) : null
  const { quote, error: quoteError } = useQuote(req)
  const overLimit = !!quote && overBudget(quote)

  async function launch() {
    if (!req || !quote) return
    setSending(true); setError(null)
    try {
      // Дороже лимита — кнопка называлась «Разрешить и запустить»: согласие уходит на отпечаток показанной оценки.
      await launchRun(api, req, quote)
      setUploads([]); setPid(null); setFine(false)
      onCreated()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSending(false)
    }
  }

  /** Переключить воркфлоу группы: файлы, подсказка и одноимённые параметры переезжают в черновик нового варианта. */
  function pickVariant(to: Pipeline) {
    if (!pipeline || !draft) return
    const next = carryVariant(pipeline, to, draft, familyOf)
    rememberLast(to, next)
    setDrafts((all) => ({ ...all, [to.id]: next }))
    setPid(to.id)
  }

  const compare = pipeline && draft ? compareRequests(options, pipeline, draft, uploads, familyOf) : null

  /** «Сравнить варианты»: N обычных прогонов подряд, по одному на вариант; название варианта видно в заголовке ленты. */
  async function launchAll() {
    if (!compare?.runs.length) return
    setSending(true); setError(null);
    try {
      for (const r of compare.runs) {
        // Цену каждого варианта человек здесь не видел, поэтому согласия нет: вариант дороже лимита встанет ждать
        // «да» на своей странице, остальные пойдут сразу.
        await launchRun(api, r.req, null)
      }
      setUploads([]); setPid(null); setFine(false)
      onCreated()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSending(false)
    }
  }

  function toggleStyle(p: Pipeline, id: string) {
    const cur = pickedStyles(draft!)
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : p.presets!.map((x) => x.id).filter((x) => x === id || cur.includes(x))
    setDraft((d) => (next.length > 1 ? setPresetVary(d, next) : next.length === 1 ? selectPreset(p, { ...d, vary: null }, next[0]!) : selectPreset(p, { ...d, vary: null }, null)))
  }

  return (
    <section
      aria-label="Постановка"
      onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); setOver(false); void take([...e.dataTransfer.files]) }}
      className={`rounded-lg border border-dashed p-3 md:p-4 ${over ? 'border-accent bg-accent-soft' : 'border-line bg-panel'}`}
    >
      <input ref={input} type="file" multiple accept="image/*,video/*,.zip,application/zip" className="sr-only" aria-label="Выбрать файлы" onChange={(e) => void take([...(e.target.files ?? [])])} />

      {uploads.length === 0 ? (
        <div className="flex flex-wrap items-center gap-3">
          <span className="grid size-10 place-items-center rounded-lg bg-accent-soft text-accent"><IconUpload /></span>
          <div className="min-w-0 flex-1">
            <div className="font-medium">Перетащи картинки или видео сюда</div>
            <div className="text-[12px] text-mute">Можно сразу много, можно zip с картинками. С телефона — из галереи.</div>
          </div>
          <button type="button" disabled={busy} onClick={() => input.current?.click()} className={`${big} ${idle} w-full sm:w-auto`}>{busy ? 'Загружаю…' : 'Выбрать файлы'}</button>
          <PcFilesPicker onPick={addPicked} className="w-full sm:w-auto" />
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ul className="flex min-w-0 flex-1 gap-2 overflow-x-auto px-1 pb-1 pt-2" aria-label="Загруженные файлы">
              {uploads.map((u) => (
                <li key={u.name} className="relative shrink-0">
                  {u.thumb
                    ? <img src={u.thumb} alt={u.original} onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-16 rounded-md bg-raise object-cover" />
                    : u.kind === 'video'
                    ? <video src={`${u.url}#t=0.1`} muted preload="metadata" className="size-16 rounded-md bg-stage object-cover" />
                    : <img src={u.url} alt={u.original} onError={(e) => { e.currentTarget.style.visibility = 'hidden' }} className="size-16 rounded-md bg-raise object-cover" />}
                  <button type="button" aria-label={`Убрать ${u.original}`} onClick={() => setUploads((x) => x.filter((y) => y !== u))}
                    className="absolute -right-1.5 -top-1.5 grid size-5 cursor-pointer place-items-center rounded-full bg-ink text-[11px] text-bg">×</button>
                </li>
              ))}
            </ul>
            <button type="button" disabled={busy} onClick={() => input.current?.click()} className="min-h-9 cursor-pointer rounded-md border border-line px-3 text-mute hover:bg-raise hover:text-ink">{busy ? 'Загружаю…' : '+ ещё'}</button>
            <PcFilesPicker compact onPick={addPicked} />
            <button type="button" onClick={() => { setUploads([]); setPid(null) }} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">убрать всё</button>
          </div>

          <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Что сделать">
            {primary.map((p) => (
              <button key={p.id} type="button" aria-pressed={pid === p.id} onClick={() => setPid(pid === p.id ? null : p.id)} className={`${big} ${pid === p.id ? on : idle}`}>
                {PRIMARY[p.id]!.word}{p.presets?.length ? ' ▾' : ''}
              </button>
            ))}
            {others.length > 0 && (
              <div className="relative">
                <button type="button" aria-expanded={more} onClick={() => setMore((v) => !v)} className={`${big} ${others.some((o) => sameGroup(pipeline, o)) ? on : idle}`}>Ещё ▾</button>
                {more && (
                  <ul className="absolute left-0 top-full z-20 mt-1 min-w-52 rounded-md border border-line bg-panel p-1 shadow-lg">
                    {others.map((p) => (
                      <li key={p.id}><button type="button" onClick={() => { setPid(p.id); setMore(false) }} className="block min-h-9 w-full cursor-pointer rounded px-3 py-1.5 text-left hover:bg-raise">{entryTitle(options, p)}</button></li>
                    ))}
                  </ul>
                )}
              </div>
            )}
            {primary.length + others.length === 0 && <span className="text-mute">Для таких файлов нет пайплайна.</span>}
          </div>

          {pipeline && draft && (
            <>
              {variants.length > 1 && (
                <VariantSwitch variants={variants} current={pipeline} onPick={pickVariant}
                  extra={compare && compare.runs.length > 1 ? (
                    <button type="button" disabled={sending} onClick={() => void launchAll()} title={`Те же файлы через каждый воркфлоу: по прогону на вариант, один за другим${compare.skipped.length ? `. Пропущено (не подходит или не хватает стиля): ${compare.skipped.map((x) => x.variant ?? x.title).join(', ')}` : ''}`}
                      className="min-h-9 cursor-pointer rounded-md border border-line px-3 text-[13px] text-mute hover:bg-raise hover:text-ink disabled:cursor-not-allowed disabled:opacity-50">
                      сравнить варианты ({compare.runs.length})
                    </button>
                  ) : null} />
              )}
              {pipeline.presets?.length ? (
                <div role="group" aria-label="Стили" className="flex flex-wrap items-center gap-1.5">
                  {pipeline.presets.map((p) => (
                    <button key={p.id} type="button" title={p.hint} aria-pressed={pickedStyles(draft).includes(p.id)} onClick={() => toggleStyle(pipeline, p.id)}
                      className={`min-h-9 cursor-pointer rounded-full border px-3 py-1 ${pickedStyles(draft).includes(p.id) ? on + ' font-medium' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>{p.label}</button>
                  ))}
                  <button type="button" aria-pressed={pickedStyles(draft).length === pipeline.presets.length} onClick={() => setDraft((d) => setPresetVary(d, pipeline.presets!.map((p) => p.id)))}
                    className={`min-h-9 cursor-pointer rounded-full border px-3 ${pickedStyles(draft).length === pipeline.presets.length ? on + ' font-medium' : 'border-line text-mute hover:bg-raise hover:text-ink'}`}>Все</button>
                  {pickedStyles(draft).length > 0 && <button type="button" onClick={() => setDraft((d) => selectPreset(pipeline, { ...d, vary: null }, null))} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">снять</button>}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <p className="min-w-0 flex-1 text-[13px]" aria-live="polite">
                  {needsStyle(pipeline, draft) ? <span className="font-sans text-mute">Выбери стиль (или несколько — «Все»).</span>
                    : missing.length ? <span className="font-sans text-mute">Не хватает: {missing.join(', ')} — в «Настройки».</span>
                    : quoteError ? <span role="alert" className="font-sans text-st-fail">{quoteError}</span>
                    : quote && req ? <>{stepsFormula(pipeline, req, quote.steps)} · ~{formatDuration(quote.seconds)} карты</>
                    : <span className="font-sans text-mute">Считаю…</span>}
                </p>
                <button type="button" aria-expanded={fine} onClick={() => setFine((v) => !v)} className="min-h-10 cursor-pointer rounded-md px-2 text-mute hover:text-ink">Настройки</button>
                <button type="button" disabled={!req || !quote || sending} onClick={() => void launch()} className={`${big} border-transparent bg-accent text-accent-ink hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50`}>
                  {sending ? 'Ставлю…' : overLimit ? 'Разрешить и запустить' : 'Запустить'}
                </button>
              </div>
              {overLimit && quote && (
                <p role="status" className="text-[12px] text-st-cancelling">
                  Дороже лимита: ~{formatDuration(quote.seconds)} карты при лимите {formatDuration(quote.budget)}. Кнопка — согласие на этот запуск и до этой цены.
                </p>
              )}
              {fine && (
                <div className="flex flex-col gap-4 border-t border-line pt-3">
                  <ParamFieldList pipeline={pipeline} draft={draft} setDraft={setDraft} skip={(p) => p.name === eachParam?.name || (p.type === 'image' || p.type === 'video')} />
                  <SaveBlock save={draft.save} compare={!!draft.vary} req={req} onChange={(save) => { rememberSave(pipeline.id, save); setDraft((d) => ({ ...d, save })) }} />
                  <p className="text-[12px] text-mute">Значения по умолчанию; последние выборы запоминаются. <Link to={`/new?pipeline=${pipeline.id}`} className="underline hover:text-ink">Подробная форма</Link></p>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {error && <div className="mt-3"><Notice tone="error">{error}</Notice></div>}
    </section>
  )
}
