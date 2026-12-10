// npm run judge-agreement -- <команда>
//   make    [--src папка] [--out папка] [--good 24] [--per-kind 4] [--seed 1]   набор с браком и manifest.json
//   shuffle --manifest m.json [--seed 2] --out order.json                       те же id в другом порядке (для смещения порядка)
//   rule    --manifest m.json --out verdicts.jsonl [--min-variance 100]         поддельный судья-правило
//   score   --manifest m.json --verdicts a.jsonl [--b b.jsonl] [--shuffled s.jsonl] --out report   report.md и report.json
// Исходники только читаются; всё новое — в ~/.cache/sepia-judge-agreement (данные вне git).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { makeSet, mulberry32, readManifest, shuffled } from '../judge-defects.ts'
import { judgeAgreement, orderBias, parseVerdicts, renderMarkdown, scoreJudge, type Report } from '../judge-metrics.ts'
import { ruleJudge } from '../judge-rule.ts'

const CACHE = join(homedir(), '.cache', 'sepia-judge-agreement')
export const TARGETS = { tnr: 0.9, tpr: 0.8 }

const { positionals, values: v } = parseArgs({
  allowPositionals: true,
  options: {
    src: { type: 'string', default: resolve(import.meta.dirname, '../../../data/outputs') },
    out: { type: 'string' }, manifest: { type: 'string' }, verdicts: { type: 'string' }, b: { type: 'string' }, shuffled: { type: 'string' },
    good: { type: 'string', default: '24' }, 'per-kind': { type: 'string', default: '4' }, seed: { type: 'string', default: '1' }, 'min-variance': { type: 'string', default: '100' },
  },
})
const need = (x: string | undefined, name: string): string => { if (!x) { console.error(`нужен --${name}`); process.exit(2) } return x }
const read = (p: string) => parseVerdicts(readFileSync(p, 'utf8'))

export function buildReport(manifestPath: string, a: string, b?: string, sh?: string): Report {
  const judge = scoreJudge(readManifest(manifestPath), read(a))
  const meets = judge.tpr === null || judge.tnr === null ? null : judge.tnr >= TARGETS.tnr && judge.tpr >= TARGETS.tpr
  return { manifest: manifestPath.split('/').slice(-2).join('/'), judge, ...(b ? { against: judgeAgreement(read(a), read(b)) } : {}), ...(sh ? { order: orderBias(read(a), read(sh)) } : {}), targets: TARGETS, meetsTargets: meets }
}

const cmd = positionals[0]
if (cmd === 'make') {
  const out = v.out ?? join(CACHE, 'set')
  const items = makeSet({ srcDir: v.src!, outDir: out, good: Number(v.good), perKind: Number(v['per-kind']), seed: Number(v.seed) })
  console.log(`набор: ${items.length} файлов (${items.filter((i) => i.label === 'good').length} годных), манифест ${join(out, 'manifest.json')}`)
} else if (cmd === 'shuffle') {
  const ids = readManifest(need(v.manifest, 'manifest')).map((i) => i.id)
  const o = need(v.out, 'out')
  mkdirSync(dirname(o), { recursive: true })
  writeFileSync(o, JSON.stringify(shuffled(ids, mulberry32(Number(v.seed) + 1))) + '\n')
} else if (cmd === 'rule') {
  const m = need(v.manifest, 'manifest')
  const o = need(v.out, 'out')
  mkdirSync(dirname(o), { recursive: true })
  writeFileSync(o, ruleJudge(readManifest(m), dirname(m), Number(v['min-variance'])).map((x) => JSON.stringify(x)).join('\n') + '\n')
} else if (cmd === 'score') {
  const r = buildReport(need(v.manifest, 'manifest'), need(v.verdicts, 'verdicts'), v.b, v.shuffled)
  const o = need(v.out, 'out')
  mkdirSync(dirname(o), { recursive: true })
  writeFileSync(`${o}.json`, JSON.stringify(r, null, 2) + '\n')
  writeFileSync(`${o}.md`, renderMarkdown(r))
  console.log(renderMarkdown(r))
} else {
  console.error('команды: make | shuffle | rule | score (см. шапку файла)')
  process.exit(2)
}
