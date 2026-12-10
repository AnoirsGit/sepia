// Проверка раскладки: стоп-кадры ключевых моментов каждой сцены снимаются тем же Remotion, что рендерит ролик, но с
// `probe: true` — тогда кадр сам меряет, что вылезло за безопасную зону или обрезано коробкой (src/remotion/probe.ts),
// и пишет находки в консоль браузера. Здесь — выбор кадров (чистая функция, её проверяет тест) и запуск браузера.
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { FilmProps, LayoutProbe } from '../contract.ts'
import { VIDEO_DIR } from '../film/render.ts'

const PROBE_TAG = 'SEPIA_LAYOUT' // то же, что в src/remotion/probe.ts; импорт оттуда потянул бы DOM-типы в Node

/**
 * Какие кадры смотреть: в каждой сцене — конец каждого бита кадра (все элементы бита проявились, смены ещё нет),
 * конец голоса (кирпич досказал все шаги) и середина самого длинного субтитра (он мог не влезть в две строки).
 * Кадры — номера в ролике; повторы убраны.
 */
export function probeFrames(props: FilmProps): { scene: number; frame: number }[] {
  const out: { scene: number; frame: number }[] = []
  let start = 0
  for (const scene of props.scenes) {
    const last = scene.durationInFrames - 1
    const local = new Set<number>()
    const beats = scene.art.length
    for (let b = 0; b < beats; b++) local.add(Math.floor(((b + 1) * scene.durationInFrames) / beats) - 3)
    const voiceEnd = scene.captions.at(-1)?.to ?? scene.durationInFrames
    local.add(voiceEnd - 2)
    const longest = scene.captions.reduce<(typeof scene.captions)[number] | null>((a, c) => (a === null || c.text.length > a.text.length ? c : a), null)
    if (longest) local.add(Math.floor((longest.from + longest.to) / 2))
    for (const f of [...local].map((f) => Math.min(Math.max(f, 0), last)).sort((a, b) => a - b)) {
      if (!out.some((o) => o.frame === start + f)) out.push({ scene: scene.number, frame: start + f })
    }
    start += scene.durationInFrames
  }
  return out
}

/**
 * Снять кадры `probeFrames` и собрать находки. Сборка (bundle) — одна на вызов, браузер — один на все кадры: так
 * ролик на 12 сцен проверяется за минуту, а не за 15 (`remotion still` на кадр каждый раз собирал бы всё заново).
 * `stillsDir` — куда положить сами кадры PNG, чтобы посмотреть глазами; null — не сохранять.
 */
export async function probeLayout(props: FilmProps, publicDir: string, stillsDir: string | null): Promise<LayoutProbe[]> {
  const { bundle } = await import('@remotion/bundler')
  const { openBrowser, renderStill, selectComposition } = await import('@remotion/renderer')
  // Сборка копирует папку озвучки (там и картинки кадра) — десятки мегабайт; после проверки удаляется.
  const outDir = await mkdtemp(join(tmpdir(), 'sepia-layout-'))
  const browser = await openBrowser('chrome')
  try {
    const serveUrl = await bundle({ entryPoint: join(VIDEO_DIR, 'src/remotion/index.ts'), publicDir, outDir })
    const inputProps = { ...props, probe: true }
    const composition = await selectComposition({ serveUrl, id: 'Film', inputProps, puppeteerInstance: browser })
    if (stillsDir !== null) await mkdir(stillsDir, { recursive: true })
    const probes: LayoutProbe[] = []
    for (const { scene, frame } of probeFrames(props)) {
      let found: LayoutProbe | null = null
      await renderStill({
        serveUrl,
        composition,
        inputProps,
        frame,
        puppeteerInstance: browser,
        output: stillsDir === null ? null : join(stillsDir, `scene-${String(scene).padStart(2, '0')}-${frame}.png`),
        onBrowserLog: (log) => {
          if (!log.text.startsWith(PROBE_TAG + ' ')) return
          const data = JSON.parse(log.text.slice(PROBE_TAG.length + 1))
          // Последняя строка кадра — окончательная: до неё кадр мог перерисоваться (подбор шрифта, масштаб).
          found = { scene, frame, second: frame / props.profile.fps, issues: data.issues }
        },
      })
      if (found === null) throw new Error(`проверка раскладки: кадр ${frame} не прислал замер — composition без probe?`)
      probes.push(found)
    }
    return probes
  } finally {
    await browser.close({ silent: true })
    await rm(outDir, { recursive: true, force: true })
  }
}
