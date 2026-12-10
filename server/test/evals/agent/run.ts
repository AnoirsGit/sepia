// Шаг 13и: экзамен для агента — `npm run evals:agent -w server`.
//
// Каждый сценарий из scenarios/ проигрывается в своём чистом мире (world.ts): агент зовёт инструменты MCP, мир ломается
// по правилам сценария (прослойки поломок, kill -9 и SIGSTOP воркера), а в конце оценщик (grader.ts) смотрит в
// PostgreSQL, на диск и в выписку провайдера. Итог — таблица «сценарий × проверка» и код выхода: красный сценарий
// набора regression — код 1 (это гейт, урок agent-execution/06, п. 7). Сценарии набора capability — найденные дыры:
// они в таблице, но код выхода не меняют.
//
//   --only a,b    только эти сценарии (id)
//   --repeat k    каждый сценарий k раз, каждый раз в новом мире: в таблице pass^k (урок 09, п. 7)
//   --set regression|capability|all
//   SEPIA_EVAL_BREAK=idempotency,lease — нарочно сломанный вариант (world.ts, MUTANTS): часть сценариев обязана покраснеть.
//   EVALS_TMP — куда класть миры сценариев (по умолчанию ~/.cache/sepia-agent-evals); красные остаются для разбора.
import { readdir, readFile, rm, writeFile, mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { loadPipelines } from '../../../src/pipelines.ts'
import { repoPipelines } from '../../helpers.ts'
import { SKIP_NO_DB } from '../../db-helpers.ts'
import { CHECKS, grade, type Check, type CheckId } from './grader.ts'
import { play, type Scenario } from './scenario.ts'
import { MUTANTS, openWorld, type Mutant } from './world.ts'

const { values: opt } = parseArgs({ options: { only: { type: 'string' }, repeat: { type: 'string', default: '1' }, set: { type: 'string', default: 'all' } } })
const repeat = Math.max(1, Number(opt.repeat) || 1)
const mutants = new Set((process.env.SEPIA_EVAL_BREAK ?? '').split(',').map((x) => x.trim()).filter(Boolean) as Mutant[])
for (const m of mutants) if (!(m in MUTANTS)) throw new Error(`SEPIA_EVAL_BREAK: нет мутанта «${m}», есть: ${Object.keys(MUTANTS).join(', ')}`)

const dir = new URL('./scenarios/', import.meta.url).pathname
const all: Scenario[] = []
for (const f of (await readdir(dir)).filter((x) => x.endsWith('.json')).sort()) all.push(JSON.parse(await readFile(join(dir, f), 'utf8')) as Scenario)
const only = opt.only ? new Set(opt.only.split(',')) : null
const chosen = all.filter((s) => (!only || only.has(s.id)) && (opt.set === 'all' || s.set === opt.set))
if (!chosen.length) throw new Error('ни одного сценария не выбрано')

const catalog = await loadPipelines(repoPipelines)
const stamp = new Date().toISOString().replace(/[:.]/g, '-')
const runDir = join(process.env.EVALS_TMP ?? join(homedir(), '.cache', 'sepia-agent-evals'), `run-${stamp}`)
await mkdir(runDir, { recursive: true })

interface Row { sc: Scenario; passes: number; checks: Map<CheckId, number>; valid: number; seconds: number; notes: string[] }
const rows: Row[] = []
const ids = Object.keys(CHECKS) as CheckId[]
console.log(`экзамен агента: сценариев ${chosen.length}, повторов ${repeat}${mutants.size ? `, мутанты: ${[...mutants].map((m) => `${m} (${MUTANTS[m]})`).join('; ')}` : ''}`)

for (const sc of chosen) {
  const row: Row = { sc, passes: 0, checks: new Map(ids.map((id) => [id, 0])), valid: 0, seconds: 0, notes: [] }
  for (let k = 1; k <= repeat; k++) {
    const t0 = Date.now()
    const where = join(runDir, repeat > 1 ? `${sc.id}-${k}` : sc.id)
    const world = await openWorld(sc.world, { dir: where, mutants, catalog })
    if (!world) { console.error(SKIP_NO_DB); process.exit(2) }
    let checks: Check[] = []
    let invalid: string[] = []
    let trace: string[] = []
    try {
      ;({ invalid, trace } = await play(world, sc))
      // Сначала остановить воркеры и дать провайдеру досчитать: оценка — по миру, который больше не меняется.
      await world.stopWorkers()
      await world.quiet(15_000)
      checks = await grade({ pool: world.db.pool, outputsDir: world.outputsDir, ledger: await world.ledger(), providerFiles: [...world.comfy.disk], expect: sc.expect })
    } catch (e) {
      invalid.push(`экзамен упал: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`)
    } finally {
      await world.close().catch((e) => invalid.push(`мир не закрылся: ${e instanceof Error ? e.message : e}`))
    }
    const ok = invalid.length === 0 && checks.length === ids.length && checks.every((c) => c.ok)
    row.seconds += (Date.now() - t0) / 1000
    if (invalid.length === 0) row.valid++
    for (const c of checks) if (c.ok) row.checks.set(c.id, row.checks.get(c.id)! + 1)
    if (ok) row.passes++
    else row.notes.push(...invalid.map((x) => `не состоялся: ${x}`), ...checks.filter((c) => !c.ok).flatMap((c) => c.detail.slice(0, 4).map((x) => `${CHECKS[c.id]}: ${x}`)))
    await writeFile(join(where, 'report.json'), JSON.stringify({ id: sc.id, ok, invalid, checks, trace }, null, 2)).catch(() => {})
    if (ok && !process.env.EVALS_KEEP) await rm(where, { recursive: true, force: true }) // зелёный мир не нужен; красный — для разбора
    console.log(`  ${ok ? '✓' : '✗'} ${sc.id}${repeat > 1 ? ` #${k}` : ''} — ${((Date.now() - t0) / 1000).toFixed(1)} с`)
  }
  rows.push(row)
}

// ── Таблица: markdown, её можно вставить в файл шага как есть ─────────────────────────────────────────────────────
const mark = (n: number) => (n === repeat ? '✓' : n === 0 ? '✗' : `${n}/${repeat}`)
const head = ['сценарий', 'набор', 'состоялся', ...ids.map((id) => CHECKS[id]), repeat > 1 ? `pass^${repeat}` : 'вердикт', 'с']
const lines = [
  `| ${head.join(' | ')} |`,
  `|${head.map(() => '---').join('|')}|`,
  ...rows.map((r) => `| ${[r.sc.id, r.sc.set, mark(r.valid), ...ids.map((id) => mark(r.checks.get(id)!)), r.passes === repeat ? 'прошёл' : r.passes === 0 ? 'НЕ ПРОШЁЛ' : `${r.passes}/${repeat}`, (r.seconds / repeat).toFixed(1)].join(' | ')} |`),
]
console.log(`\n${lines.join('\n')}\n`)
for (const r of rows.filter((x) => x.passes < repeat)) console.log(`${r.sc.id}:\n${[...new Set(r.notes)].slice(0, 8).map((x) => `  - ${x}`).join('\n')}`)

const red = rows.filter((r) => r.sc.set === 'regression' && r.passes < repeat)
const known = rows.filter((r) => r.sc.set === 'capability' && r.passes < repeat)
const regression = rows.filter((r) => r.sc.set === 'regression').length
console.log(`\n${[
  regression ? `regression: прошло ${regression - red.length} из ${regression}` : '',
  known.length ? `capability (найденные дыры, код выхода не меняют): красных ${known.length} из ${rows.length - regression}` : '',
].filter(Boolean).join('; ')}. Миры красных сценариев: ${runDir}`)
await writeFile(join(runDir, 'table.md'), `${lines.join('\n')}\n`)
process.exit(red.length ? 1 : 0)
