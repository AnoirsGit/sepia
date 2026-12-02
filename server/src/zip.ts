// Zip с результатами прогона. Собирается потоком: файл читается кусками и сразу уходит клиенту,
// весь архив в памяти не лежит. Картинки и видео уже сжаты, поэтому кладём без сжатия (ZipPassThrough).
import { createReadStream } from 'node:fs'
import { once } from 'node:events'
import { basename, extname } from 'node:path'
import { PassThrough } from 'node:stream'
import { Zip, ZipPassThrough, strToU8 } from 'fflate'
import { GuardError, readablePath } from './guard.ts'
import type { RunDetail } from '../../shared/types.ts'

export interface ZipPlan {
  files: Array<{ abs: string; name: string }>
  skipped: string[] // пути, которых нет на диске
}

/** Что класть в архив: готовые шаги (только отмеченные, если просили), имена — последняя часть пути, без повторов. */
export async function planZip(detail: RunDetail, where: string | ((root: string | undefined) => string | undefined), onlyStarred: boolean): Promise<ZipPlan> {
  const files: ZipPlan['files'] = []
  const skipped: string[] = []
  const used = new Set<string>()
  for (const s of detail.steps) {
    if (s.status !== 'succeeded' || !s.result || (onlyStarred && !s.starred)) continue
    let abs: string
    try {
      const rootDir = typeof where === 'string' ? where : where(s.result.root) // строка — один корень результатов (старый вызов)
      if (!rootDir) throw new GuardError('not_found', 'Корня больше нет.')
      abs = await readablePath(rootDir, s.result.path) // не файл, нет на диске или ссылка наружу — пропуск
    } catch (e) {
      if (!(e instanceof GuardError)) throw e
      skipped.push(s.result.path)
      continue
    }
    // Одно имя в двух папках: второму добавим -2, -3, как и в именах результатов.
    const base = basename(s.result.path)
    const ext = extname(base)
    let name = base
    for (let n = 2; used.has(name); n++) name = `${base.slice(0, base.length - ext.length)}-${n}${ext}`
    used.add(name)
    files.push({ abs, name })
  }
  return { files, skipped }
}

/** Поток zip. Пишет в PassThrough и ждёт «drain», когда клиент не успевает: память не растёт. */
export function zipStream(plan: ZipPlan): PassThrough {
  const out = new PassThrough()
  const zip = new Zip((err, chunk, final) => {
    if (err) return void out.destroy(err)
    out.write(chunk)
    if (final) out.end()
  })
  void (async () => {
    try {
      for (const f of plan.files) {
        const entry = new ZipPassThrough(f.name)
        zip.add(entry)
        for await (const chunk of createReadStream(f.abs)) {
          if (out.destroyed) return // клиент ушёл
          entry.push(chunk as Uint8Array)
          if (out.writableNeedDrain) await once(out, 'drain')
        }
        entry.push(new Uint8Array(0), true)
      }
      if (plan.skipped.length) {
        const note = new ZipPassThrough('_пропущено.txt')
        zip.add(note)
        note.push(strToU8('Этих файлов нет на диске, в архив они не попали:\n' + plan.skipped.join('\n') + '\n'), true)
      }
      zip.end()
    } catch (e) {
      out.destroy(e instanceof Error ? e : new Error(String(e)))
    }
  })()
  return out
}
