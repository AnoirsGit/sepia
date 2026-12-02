import { useCallback, useMemo, useRef, useState } from 'react'
import type { FsEntry, Upload } from '@contract'
import { api, errorText } from '@/shared/api'
import { Sheet } from '@/features/fs-browser/ui/Sheet'
import { FsBrowser } from '@/features/fs-browser/ui/FsBrowser'
import { joinPath, uploadOfFile } from '@/features/fs-browser/model/paths'
import { countWord, formatBytes } from '@/shared/lib/format'
import { IconMonitor } from '@/shared/ui/icons'

const MAX_FOLDER = 500 // как у сервера: одна папка даёт не больше столько файлов (FS_FOLDER_MAX)

/**
 * «С этого ПК»: тот же проводник, но в режиме выбора. Отметил файлы или целую папку — они ложатся в полосу постановки
 * как загруженные, с миниатюрами с сервера. Сами файлы никуда не копируются: на карту их читает сервер прямо с диска.
 */
export function PcFilesPicker({ onPick, only, compact = false, className = '' }: { onPick: (uploads: Upload[]) => void; only?: 'image' | 'video'; compact?: boolean; className?: string }) {
  const [open, setOpen] = useState(false)
  const [where, setWhere] = useState<{ root: string; path: string }>({ root: '', path: '' })
  const [picked, setPicked] = useState<Map<string, Upload>>(new Map())
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const first = useRef(true)

  async function start() {
    setError(null); setPicked(new Map())
    if (first.current || !where.root) {
      // Первый раз — с первого корня; потом окно помнит, где остановился.
      try {
        const roots = await api.fsRoots()
        setWhere({ root: roots[0]?.id ?? 'outputs', path: '' })
        first.current = false
      } catch (e) { setError(errorText(e)) }
    }
    setOpen(true)
  }

  const go = useCallback((root: string, path: string) => setWhere({ root, path }), [])
  const thumbOf = (root: string, path: string) => api.fsThumbUrl(root, path)
  const names = useMemo(() => new Set(picked.keys()), [picked])
  const fits = (k: 'image' | 'video') => !only || only === k

  function toggleFile(e: FsEntry, dir: string) {
    if (e.kind === 'dir') return
    const u = uploadOfFile(where.root, dir, { name: e.name, kind: e.kind, size: e.size }, thumbOf)
    setPicked((m) => { const n = new Map(m); if (n.has(u.name)) n.delete(u.name); else n.set(u.name, u); return n })
  }

  // Папка целиком: берём её файлы (не глубже одного уровня, как архив), снимаем отметку, если всё уже выбрано.
  async function toggleFolder(e: FsEntry, dir: string) {
    setError(null); setBusy(true)
    try {
      const sub = joinPath(dir, e.name)
      const l = await api.fsList(where.root, sub)
      const files = l.entries.filter((x) => x.kind !== 'dir' && fits(x.kind as 'image' | 'video'))
      if (files.length > MAX_FOLDER) throw new Error(`В папке «${e.name}» больше ${MAX_FOLDER} файлов. Выбери часть.`)
      if (files.length === 0) throw new Error(`В папке «${e.name}» нет подходящих файлов.`)
      const ups = files.map((f) => uploadOfFile(where.root, sub, { name: f.name, kind: f.kind as 'image' | 'video', size: f.size }, thumbOf))
      setPicked((m) => {
        const n = new Map(m)
        const all = ups.every((u) => n.has(u.name))
        for (const u of ups) { if (all) n.delete(u.name); else n.set(u.name, u) }
        return n
      })
    } catch (err) { setError(errorText(err)) } finally { setBusy(false) }
  }

  function done() {
    onPick([...picked.values()])
    setOpen(false)
  }

  const total = [...picked.values()].reduce((s, u) => s + u.bytes, 0)

  return (
    <>
      <button type="button" onClick={() => void start()} className={`inline-flex cursor-pointer items-center justify-center gap-2 border border-line bg-panel hover:bg-raise ${compact ? 'min-h-9 rounded-md px-3 text-mute hover:text-ink' : 'min-h-11 rounded-lg px-4 py-2 text-[15px] font-medium'} ${className}`}>
        <IconMonitor size={compact ? 16 : 18} />С этого ПК
      </button>
      {open && where.root && (
        <Sheet title="С этого ПК" onClose={() => setOpen(false)}
          footer={
            <div className="flex flex-col gap-2">
              {error && <p role="alert" className="text-st-fail">{error}</p>}
              <div className="flex items-center gap-3">
                <p className="num min-w-0 flex-1 text-[13px] text-mute" aria-live="polite">
                  {picked.size ? `${countWord(picked.size, 'файл', 'файла', 'файлов')} · ${formatBytes(total)}` : 'Отметь файлы или целую папку.'}
                </p>
                {picked.size > 0 && <button type="button" onClick={() => setPicked(new Map())} className="cursor-pointer text-[12px] text-mute underline hover:text-ink">снять всё</button>}
              </div>
              <button type="button" disabled={picked.size === 0 || busy} onClick={done}
                className="min-h-12 w-full cursor-pointer rounded-lg border border-accent bg-accent px-4 text-[15px] font-medium text-accent-ink disabled:cursor-not-allowed disabled:opacity-50">
                {busy ? 'Читаю папку…' : picked.size ? `Добавить: ${picked.size}` : 'Добавить'}
              </button>
            </div>
          }>
          <FsBrowser mode="files" where={where} onGo={go} selected={names} only={only} onToggleFile={toggleFile} onToggleFolder={(e, d) => void toggleFolder(e, d)} />
          <p className="px-4 pb-4 text-[12px] text-mute">Файлы остаются на месте: sepia читает их с диска сама, когда дойдёт очередь. Изменишь файл после постановки — шаг остановится с понятной причиной.</p>
        </Sheet>
      )}
    </>
  )
}
