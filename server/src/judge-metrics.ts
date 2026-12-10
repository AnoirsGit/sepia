// Метрики судьи по файлу вердиктов. Чистые функции, без файлов и ffmpeg: считаются на таблицах, которые можно
// проверить на бумаге. «Брак пойман» = судья сказал pass:false на файле, где метка «bad».

export type Label = 'good' | 'bad'
export interface ManifestItem { id: string; file: string; label: Label; kind: string; source: string }
export interface Verdict { id: string; pass: boolean }

export interface Confusion {
  /** брак, который судья отклонил */ caught: number
  /** брак, который судья пропустил */ missed: number
  /** годное, которое судья принял */ accepted: number
  /** годное, которое судья отклонил зря */ falseReject: number
}

export interface KindRecall { kind: string; total: number; caught: number; recall: number | null }

export interface JudgeScore {
  n: number
  confusion: Confusion
  /** доля пойманного брака */ tpr: number | null
  /** доля принятого годного */ tnr: number | null
  /** из отклонённого — сколько действительно брак */ precision: number | null
  accuracy: number | null
  /** каппа Коэна: вердикт судьи против метки */ kappa: number | null
  byKind: KindRecall[]
  /** id из манифеста, на которые вердикта нет */ missingVerdicts: string[]
}

const ratio = (a: number, b: number): number | null => (b === 0 ? null : a / b)

/** Каппа по четырём клеткам таблицы 2×2: (po − pe) / (1 − pe). При pe = 1 (все в одном углу) — не определена. */
export function cohenKappa(a: number, b: number, c: number, d: number): number | null {
  const n = a + b + c + d
  if (n === 0) return null
  const po = (a + d) / n
  const pe = ((a + b) * (a + c) + (c + d) * (b + d)) / (n * n)
  return pe === 1 ? null : (po - pe) / (1 - pe)
}

export function parseVerdicts(text: string): Verdict[] {
  const out: Verdict[] = []
  for (const [i, line] of text.split('\n').entries()) {
    if (!line.trim()) continue
    let v: unknown
    try { v = JSON.parse(line) } catch { throw new Error(`строка ${i + 1}: не JSON`) }
    const o = v as { id?: unknown; pass?: unknown }
    if (typeof o?.id !== 'string' || typeof o.pass !== 'boolean') throw new Error(`строка ${i + 1}: нужны {id: строка, pass: true|false}`)
    out.push({ id: o.id, pass: o.pass })
  }
  return out
}

const toMap = (vs: Verdict[]) => new Map(vs.map((v) => [v.id, v.pass]))

export function scoreJudge(items: ManifestItem[], verdicts: Verdict[]): JudgeScore {
  const pass = toMap(verdicts)
  const confusion: Confusion = { caught: 0, missed: 0, accepted: 0, falseReject: 0 }
  const kinds = new Map<string, { total: number; caught: number }>()
  const missingVerdicts: string[] = []
  for (const it of items) {
    const p = pass.get(it.id)
    if (p === undefined) { missingVerdicts.push(it.id); continue }
    if (it.label === 'bad') {
      const k = kinds.get(it.kind) ?? { total: 0, caught: 0 }
      k.total++
      if (p) confusion.missed++
      else { confusion.caught++; k.caught++ }
      kinds.set(it.kind, k)
    } else if (p) confusion.accepted++
    else confusion.falseReject++
  }
  const { caught, missed, accepted, falseReject } = confusion
  const n = caught + missed + accepted + falseReject
  return {
    n, confusion,
    tpr: ratio(caught, caught + missed),
    tnr: ratio(accepted, accepted + falseReject),
    precision: ratio(caught, caught + falseReject),
    accuracy: ratio(caught + accepted, n),
    // «судья принял / метка годное» = a; «принял / брак» = b; «отклонил / годное» = c; «отклонил / брак» = d
    kappa: cohenKappa(accepted, missed, falseReject, caught),
    byKind: [...kinds].map(([kind, k]) => ({ kind, total: k.total, caught: k.caught, recall: ratio(k.caught, k.total) })).sort((x, y) => x.kind.localeCompare(y.kind)),
    missingVerdicts,
  }
}

export interface Agreement { common: number; agree: number; share: number | null; kappa: number | null }

/** Согласие двух судей между собой — по общим id; правду они не знают, это только «похожи ли». */
export function judgeAgreement(a: Verdict[], b: Verdict[]): Agreement {
  const mb = toMap(b)
  let pp = 0, pf = 0, fp = 0, ff = 0
  for (const v of a) {
    const w = mb.get(v.id)
    if (w === undefined) continue
    if (v.pass && w) pp++; else if (v.pass) pf++; else if (w) fp++; else ff++
  }
  const common = pp + pf + fp + ff
  return { common, agree: pp + ff, share: ratio(pp + ff, common), kappa: cohenKappa(pp, pf, fp, ff) }
}

export interface OrderBias { common: number; flipped: number; share: number | null; flips: string[] }

/** Смещение порядка: тот же судья на том же наборе в другом порядке; доля id, где вердикт перевернулся. */
export function orderBias(original: Verdict[], shuffled: Verdict[]): OrderBias {
  const ms = toMap(shuffled)
  const flips: string[] = []
  let common = 0
  for (const v of original) {
    const w = ms.get(v.id)
    if (w === undefined) continue
    common++
    if (w !== v.pass) flips.push(v.id)
  }
  return { common, flipped: flips.length, share: ratio(flips.length, common), flips }
}

export interface Report { manifest: string; judge: JudgeScore; against?: Agreement; order?: OrderBias; targets: { tnr: number; tpr: number }; meetsTargets: boolean | null }

const pct = (x: number | null) => (x === null ? '—' : `${(x * 100).toFixed(1)}%`)
const num = (x: number | null) => (x === null ? '—' : x.toFixed(3))

export function renderMarkdown(r: Report): string {
  const j = r.judge, c = j.confusion
  const L: string[] = []
  L.push('# Согласие судьи с правдой', '')
  L.push(`Набор: ${r.manifest}. Файлов с вердиктом: ${j.n}${j.missingVerdicts.length ? `, без вердикта: ${j.missingVerdicts.length}` : ''}.`, '')
  L.push('| Мера | Значение |', '|---|---|')
  L.push(`| TPR — брак пойман | ${pct(j.tpr)} |`, `| TNR — годное пропущено | ${pct(j.tnr)} |`, `| Точность отказов (precision) | ${pct(j.precision)} |`, `| Accuracy | ${pct(j.accuracy)} |`, `| Каппа Коэна против меток | ${num(j.kappa)} |`, '')
  L.push(`Цель: TNR ≥ ${r.targets.tnr} при TPR ≥ ${r.targets.tpr} — ${r.meetsTargets === null ? 'не определить' : r.meetsTargets ? 'достигнута' : 'не достигнута, править рубрику'}.`, '')
  L.push('## Матрица ошибок', '', '| | судья отклонил | судья принял |', '|---|---|---|')
  L.push(`| брак | ${c.caught} | ${c.missed} |`, `| годное | ${c.falseReject} | ${c.accepted} |`, '')
  L.push('## Полнота по видам брака', '', '| Вид | Всего | Поймано | Полнота |', '|---|---|---|---|')
  for (const k of j.byKind) L.push(`| ${k.kind} | ${k.total} | ${k.caught} | ${pct(k.recall)} |`)
  L.push('')
  if (r.against) L.push('## Два судьи между собой', '', `Общих файлов: ${r.against.common}; одинаковый вердикт: ${pct(r.against.share)}; каппа: ${num(r.against.kappa)}. Это согласие друг с другом, а не с правдой: два судьи могут одинаково ошибаться.`, '')
  if (r.order) L.push('## Смещение порядка', '', `Тот же набор в перемешанном порядке: вердикт перевернулся на ${r.order.flipped} из ${r.order.common} (${pct(r.order.share)}).${r.order.flips.length ? ` Переворотов: ${r.order.flips.slice(0, 10).join(', ')}${r.order.flips.length > 10 ? ', …' : ''}.` : ''}`, '')
  L.push('Брак синтетический: он ловит грубые поломки, но не тонкие (чужие пальцы, не тот стиль, не то по смыслу). Высокие TPR и TNR здесь — необходимое условие, а не доказательство хорошей приёмки.')
  return L.join('\n') + '\n'
}
