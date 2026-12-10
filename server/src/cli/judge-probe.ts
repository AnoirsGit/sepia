// npm run judge:probe -- <разметка.tsv> [рубрика] — проба судьи на карте через очередь sepia (шаг 13а).
//
// Разметка — твой вердикт по той же рубрике, строка на картинку: «fs:outputs/<путь><таб>pass» или «…<таб>fail»;
// пустые строки и строки с # пропускаются. Скрипт ставит ОДИН прогон judge-image на все картинки (POST /runs), ждёт
// итога (GET /runs/:id) и печатает по картинке твой вердикт, вердикт судьи, секунды карты и доводы, а внизу — секунды
// карты на картинку, TPR, TNR, согласие, каппу и сколько ответов было не по схеме.
//
// Карту занимает только очередь: скрипт — такой же клиент HTTP API, как форма и MCP (SEPIA_URL), ComfyUI он не знает.
// Дороже лимита — прогон ждёт согласия в интерфейсе, скрипт ждёт вместе с ним.
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { RunDetail } from '../../../shared/types.ts'
import { judgeCheck, type Labeled } from '../judge.ts'

export interface Label { item: string; human: boolean }

/** Разметка из TSV. Кривая строка — ошибка с номером строки: молча выкинутая картинка испортила бы числа. */
export function parseLabels(text: string): Label[] {
  const out: Label[] = []
  text.split('\n').forEach((raw, i) => {
    const line = raw.trim()
    if (!line || line.startsWith('#')) return
    const [item, word, ...rest] = line.split('\t').map((x) => x.trim())
    if (!item || rest.length || (word !== 'pass' && word !== 'fail')) throw new Error(`разметка, строка ${i + 1}: нужно «картинка<таб>pass» или «картинка<таб>fail», а стоит «${line}»`)
    if (out.some((l) => l.item === item)) throw new Error(`разметка, строка ${i + 1}: «${item}» размечена дважды`)
    out.push({ item, human: word === 'pass' })
  })
  if (!out.length) throw new Error('разметка пустая')
  return out
}

const pct = (x: number | null) => (x === null ? '—' : `${Math.round(x * 100)}%`)

/** Отчёт по готовому прогону: строка на картинку и итог. Картинки сопоставляются по `item` шага. */
export function report(d: RunDetail, labels: Label[]): string[] {
  const lines = ['| Картинка | Ты | Судья | Счёт | Карта, с | Доводы или причина |', '|---|---|---|---|---|---|']
  const cases: Labeled[] = []
  const secs: number[] = []
  for (const l of labels) {
    const s = d.steps.find((x) => x.item === l.item)
    const v = s?.answer?.verdict
    const gpu = s?.answer?.gpuSeconds ?? null
    if (gpu !== null) secs.push(gpu)
    cases.push({ human: l.human, judge: v ? v.pass : null })
    const why = v ? v.reasons.join('; ') : s ? `${s.status}${s.failure ? ` (${s.failure})` : ''}: ${s.error ?? 'вердикта нет'}` : 'шага нет'
    lines.push(`| ${l.item} | ${l.human ? 'pass' : 'fail'} | ${v ? (v.pass ? 'pass' : 'fail') : '—'} | ${v ? v.score : '—'} | ${gpu ?? '—'} | ${why.replaceAll('|', '/').slice(0, 160)} |`)
  }
  const c = judgeCheck(cases)
  const avg = secs.length ? Math.round((secs.reduce((a, b) => a + b, 0) / secs.length) * 10) / 10 : null
  lines.push('')
  lines.push(`Картинок ${c.n}, без вердикта ${c.noVerdict}. Карта: ${avg ?? '—'} с на картинку (по отметкам ComfyUI, без очереди).`)
  lines.push(`TPR (поймал брак) ${pct(c.tpr)} · TNR (пропустил годное) ${pct(c.tnr)} · согласие ${pct(c.agreement)} · каппа ${c.kappa ?? '—'}`)
  return lines
}

const FINAL = new Set(['succeeded', 'failed', 'cancelled'])

async function main(file: string, rubric: string): Promise<number> {
  const base = process.env.SEPIA_URL ?? 'http://127.0.0.1:8801'
  // npm запускает скрипт из server/, а путь к разметке человек пишет от той папки, где набрал команду (INIT_CWD).
  const labels = parseLabels(await readFile(resolve(process.env.INIT_CWD ?? process.cwd(), file), 'utf8'))
  const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
    const res = await fetch(base + path, { ...init, headers: { 'content-type': 'application/json' } })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) throw new Error(`${path}: ${res.status} ${(body as { message?: string }).message ?? ''}`)
    return body as T
  }
  const run = await call<{ id: string }>('/runs', { method: 'POST', body: JSON.stringify({ pipelineId: 'judge-image', params: { rubric }, items: labels.map((l) => l.item) }) })
  console.log(`прогон ${run.id}: ${labels.length} картинок, рубрика ${rubric}`)
  const until = Date.now() + 60 * 60_000
  let said = ''
  for (;;) {
    const d = await call<RunDetail>(`/runs/${run.id}`)
    const now = `${d.run.status} ${d.run.doneSteps}/${d.run.steps}${d.run.reason ? ` — ${d.run.reason}` : ''}`
    if (now !== said) { console.log(now); said = now }
    if (FINAL.has(d.run.status)) {
      for (const line of report(d, labels)) console.log(line)
      return d.run.status === 'cancelled' ? 1 : 0
    }
    if (Date.now() > until) { console.log('час прошёл, прогон не закончен — смотри его в интерфейсе'); return 1 }
    await new Promise((r) => setTimeout(r, 3000))
  }
}

// Запускаем только как программу, а не при импорте из теста.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const [file, rubric = 'artifacts'] = process.argv.slice(2)
  if (!file) { console.error('npm run judge:probe -- <разметка.tsv> [artifacts|prompt-match|text-garbage|blank]'); process.exitCode = 2 }
  else {
    try {
      process.exitCode = await main(file, rubric)
    } catch (e) {
      console.error(e instanceof Error ? e.message : String(e)) // ошибка разметки или ответ API — без стека
      process.exitCode = 1
    }
  }
}
