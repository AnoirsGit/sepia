// Экран «Ролики»: что собрала видеолиния (`video/`) в `data/video/<курс>/<урок>/out/*.mp4`.
// Только чтение: список, файл с перемоткой, проверка перед публикацией. Рендер отсюда не запускается.
//
// Безопасность пути: запрос называет ролик его id (`<урок>/<имя>`), а сервер ищет этот id в списке, который сам
// собрал обходом папки. Путь из запроса никогда не склеивается с диском — поэтому `../` и абсолютный путь просто
// не находятся в списке и дают 404.
import { execFile } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import type { VideoChapter, VideoCheck, VideoFilm, VideoFinding, VideoVerdict } from '../../shared/types.ts'

/** Ролик вместе с путём на диске. Путь остаётся на сервере, наружу идёт только `VideoFilm`. */
export interface VideoEntry {
  film: VideoFilm
  path: string // сам mp4
  lessonDir: string // папка урока: в ней manifest.json, film/, out/
}

/** Отчёт проверки по файлам урока — та часть `FileReport` из video/src/contract.ts, что нужна экрану. */
export type VideoReport = { name: string; findings: VideoFinding[] }
/** Проверить весь урок (`video:check`); подменяется в тестах, чтобы не гонять ffmpeg по настоящему ролику. */
export type VideoRunCheck = (lessonDir: string) => Promise<VideoReport[]>

/** Глубже не ищем: раскладка видеолинии — `<курс>/<урок>/out`, третий уровень — запас на `<имя>/out` и вложенность. */
const MAX_DEPTH = 3

interface Probe {
  width: number | null
  height: number | null
  seconds: number | null
  chapters: VideoChapter[]
}

/** Размер, длина и главы одним вызовом ffprobe. Файл не читается — пустые значения, список от этого не падает. */
function probe(path: string): Promise<Probe> {
  return new Promise((resolve) => {
    execFile('ffprobe', ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-show_chapters', path], { timeout: 15000, maxBuffer: 8 * 1024 * 1024 }, (err, stdout) => {
      const empty: Probe = { width: null, height: null, seconds: null, chapters: [] }
      if (err) return resolve(empty)
      try {
        const info = JSON.parse(stdout)
        const v = (info.streams ?? []).find((s: { codec_type: string }) => s.codec_type === 'video')
        const seconds = Number(info.format?.duration)
        const chapters: VideoChapter[] = (info.chapters ?? []).map((c: { start_time: string; end_time: string; tags?: { title?: string } }, i: number) => ({
          title: c.tags?.title ?? `Глава ${i + 1}`,
          start: Number(c.start_time),
          end: Number(c.end_time),
        }))
        resolve({ width: v?.width ?? null, height: v?.height ?? null, seconds: Number.isFinite(seconds) ? seconds : null, chapters })
      } catch {
        resolve(empty)
      }
    })
  })
}

/** Название из плана `film/<имя>.json`, если план есть. */
async function planTitle(lessonDir: string, name: string): Promise<string | null> {
  try {
    const plan = JSON.parse(await readFile(join(lessonDir, 'film', `${name}.json`), 'utf8'))
    return typeof plan.title === 'string' ? plan.title : null
  } catch {
    return null
  }
}

/** Папки `out/` под корнем: обход сам, без glob, со своей глубиной. Скрытые папки пропускаем. */
async function outDirs(dir: string, depth: number): Promise<string[]> {
  let names: string[]
  try {
    names = await readdir(dir)
  } catch {
    return []
  }
  const found: string[] = []
  for (const name of names) {
    if (name.startsWith('.')) continue
    const path = join(dir, name)
    // stat, а не Dirent: папка урока может быть ссылкой (так владелец подкладывает ролик для показа).
    if (!(await stat(path).catch(() => null))?.isDirectory()) continue
    if (name === 'out') found.push(path)
    else if (depth > 1) found.push(...(await outDirs(path, depth - 1)))
  }
  return found
}

export interface VideoLibrary {
  list(): Promise<VideoEntry[]>
  find(id: string): Promise<VideoEntry | null>
  check(entry: VideoEntry): Promise<VideoCheck>
}

export function openVideoLibrary(root: string, runCheck: VideoRunCheck): VideoLibrary {
  // ffprobe на каждый показ списка дорог для часового фильма не бывает, но 20 роликов × 50 мс — заметно. Кэш по
  // размеру и времени файла: перерендер меняет и то, и другое.
  const probes = new Map<string, { key: string; probe: Probe }>()
  // Проверка урока — минуты ffmpeg. Одна на урок: ролики одного урока проверяются вместе (так устроен video:check),
  // и пока в папке ничего не поменялось, повторный запрос отдаёт тот же итог.
  const checks = new Map<string, { key: string; result: Promise<{ reports: VideoReport[] | null; error: string | null; at: string }> }>()

  async function list(): Promise<VideoEntry[]> {
    const entries: VideoEntry[] = []
    for (const out of await outDirs(root, MAX_DEPTH)) {
      const lessonDir = join(out, '..')
      const lesson = relative(root, lessonDir).split(sep).join('/')
      for (const file of (await readdir(out).catch(() => [] as string[])).filter((f) => f.endsWith('.mp4')).sort()) {
        const path = join(out, file)
        const s = await stat(path).catch(() => null)
        if (!s?.isFile()) continue
        const key = `${s.size}:${s.mtimeMs}`
        let p = probes.get(path)
        if (p?.key !== key) {
          p = { key, probe: await probe(path) }
          probes.set(path, p)
        }
        const name = file.slice(0, -'.mp4'.length)
        const { width, height } = p.probe
        // Вид — по самому кадру; кадр не прочитался — по имени, как решает video:check (`-reel-` в имени).
        const format = width !== null && height !== null ? (height > width ? 'reel' : 'video') : name.includes('-reel-') ? 'reel' : 'video'
        entries.push({
          path,
          lessonDir,
          film: { id: `${lesson}/${name}`, lesson, name, title: await planTitle(lessonDir, name), format, ...p.probe, bytes: s.size, madeAt: s.mtime.toISOString() },
        })
      }
    }
    return entries.sort((a, b) => b.film.madeAt.localeCompare(a.film.madeAt))
  }

  /** Отпечаток папки урока: всё, от чего зависит итог проверки, плюс день (проверка смотрит график публикаций). */
  async function lessonKey(dir: string): Promise<string> {
    const parts = [new Date().toDateString()]
    for (const sub of ['out', 'film', 'voice']) {
      for (const f of (await readdir(join(dir, sub)).catch(() => [] as string[])).sort()) {
        const s = await stat(join(dir, sub, f)).catch(() => null)
        parts.push(`${sub}/${f}:${s?.size}:${s?.mtimeMs}`)
      }
    }
    const m = await stat(join(dir, 'manifest.json')).catch(() => null)
    parts.push(`manifest:${m?.mtimeMs}`)
    return parts.join('|')
  }

  return {
    list,
    async find(id) {
      return (await list()).find((e) => e.film.id === id) ?? null
    },
    async check(entry) {
      const key = await lessonKey(entry.lessonDir)
      let c = checks.get(entry.lessonDir)
      if (c?.key !== key) {
        const result = runCheck(entry.lessonDir).then(
          (reports) => ({ reports, error: null, at: new Date().toISOString() }),
          (e: unknown) => ({ reports: null, error: checkError(e, root), at: new Date().toISOString() }),
        )
        c = { key, result }
        checks.set(entry.lessonDir, c)
      }
      const { reports, error, at } = await c.result
      if (!reports) return { id: entry.film.id, verdict: null, findings: [], error: `Проверка не запустилась: ${error}`, checkedAt: at }
      const report = reports.find((r) => r.name === entry.film.name)
      if (!report) return { id: entry.film.id, verdict: null, findings: [], error: 'Проверка не знает этот файл: у него нет плана в film/ (так бывает у фильма-курса).', checkedAt: at }
      return { id: entry.film.id, verdict: worst(report.findings), findings: report.findings, error: null, checkedAt: at }
    },
  }
}

/**
 * Почему проверка не запустилась — словами, без абсолютных путей: экран открывают и с телефона, путь там не нужен.
 * Самый частый случай — папка без manifest.json: так лежит фильм-курс, его собирает склейка, а не `npm run video`.
 */
export function checkError(e: unknown, root: string): string {
  const err = e as NodeJS.ErrnoException
  if (err?.code === 'ENOENT' && String(err.path ?? '').endsWith('manifest.json')) {
    return 'в папке урока нет manifest.json. Проверка перед публикацией знает ролики, собранные `npm run video` по уроку; у склеенного фильма-курса её пока нет.'
  }
  const text = e instanceof Error ? e.message : String(e)
  return text.split(root).join('data/video')
}

/** Итог — худшая находка: одно красное делает красным весь ролик. */
export function worst(findings: VideoFinding[]): VideoVerdict {
  return findings.some((f) => f.verdict === 'fail') ? 'fail' : findings.some((f) => f.verdict === 'warn') ? 'warn' : 'ok'
}

/**
 * Настоящая проверка — та же, что `npm run video:check -- <папка урока>`: день выхода — сегодня, история и личный
 * список — из `data/video/` рядом с роликами. Код видеолинии грузится лениво: серверу без роликов он не нужен.
 */
export function realVideoCheck(videoRoot: string, repoDir: string): VideoRunCheck {
  return async (lessonDir) => {
    const { checkLesson, parseLedger } = await import('../../video/src/check/check.ts')
    const { machineWords, ownerWords } = await import('../../video/src/check/personal.ts')
    const ledger = await readFile(join(videoRoot, 'ledger.csv'), 'utf8').then(parseLedger, (e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
    const d = new Date()
    const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    return checkLesson({
      dir: lessonDir,
      date,
      ledger,
      personalWords: [...machineWords(repoDir), ...(await ownerWords(join(videoRoot, 'personal.txt')))],
      voice: null,
    })
  }
}
