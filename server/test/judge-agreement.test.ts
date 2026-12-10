import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DEFECTS, makeSet, mulberry32, shuffled } from '../src/judge-defects.ts'
import { cohenKappa, judgeAgreement, orderBias, parseVerdicts, renderMarkdown, scoreJudge, type ManifestItem } from '../src/judge-metrics.ts'
import { grayVariance, ruleJudge } from '../src/judge-rule.ts'

// Таблица на бумаге: 6 годных, 4 брака. Судья принял 5 годных и 1 брак, отклонил 1 годное и 3 брака.
const item = (id: string, label: 'good' | 'bad', kind = 'original'): ManifestItem => ({ id, file: id, label, kind, source: 's' })
const paper = [
  ...['g1', 'g2', 'g3', 'g4', 'g5', 'g6'].map((i) => item(i, 'good')),
  item('b1', 'bad', 'blur'), item('b2', 'bad', 'blur'), item('b3', 'bad', 'noise'), item('b4', 'bad', 'noise'),
]
const verdicts = (rej: string[], all: ManifestItem[]) => all.map((i) => ({ id: i.id, pass: !rej.includes(i.id) }))

test('метрики на таблице, посчитанной вручную', () => {
  // отклонены: g6 (зря), b1, b2, b3; принят b4 (пропущен)
  const s = scoreJudge(paper, verdicts(['g6', 'b1', 'b2', 'b3'], paper))
  assert.deepEqual(s.confusion, { caught: 3, missed: 1, accepted: 5, falseReject: 1 })
  assert.equal(s.tpr, 3 / 4)
  assert.equal(s.tnr, 5 / 6)
  assert.equal(s.precision, 3 / 4)
  assert.equal(s.accuracy, 0.8)
  // po = 0.8; pe = (6·6 + 4·4)/100 = 0.52; kappa = 0.28/0.48
  assert.ok(Math.abs(s.kappa! - 0.28 / 0.48) < 1e-12)
  assert.deepEqual(s.byKind, [{ kind: 'blur', total: 2, caught: 2, recall: 1 }, { kind: 'noise', total: 2, caught: 1, recall: 0.5 }])
})

test('accuracy обманывает, каппа нет: судья «всё годное» на наборе 9 годных к 1 браку', () => {
  const all = [...Array.from({ length: 9 }, (_, i) => item(`g${i}`, 'good')), item('b', 'bad', 'blur')]
  const s = scoreJudge(all, verdicts([], all))
  assert.equal(s.accuracy, 0.9)
  assert.equal(s.tpr, 0)
  assert.equal(s.kappa, 0)
})

test('каппа: полное согласие = 1, один угол = не определена, нет данных = null', () => {
  assert.equal(cohenKappa(5, 0, 0, 5), 1)
  assert.equal(cohenKappa(10, 0, 0, 0), null)
  assert.equal(cohenKappa(0, 0, 0, 0), null)
})

test('пустые знаменатели дают null, а не NaN; отсутствующие вердикты перечислены', () => {
  const s = scoreJudge(paper, [{ id: 'g1', pass: true }])
  assert.equal(s.tpr, null)
  assert.equal(s.missingVerdicts.length, 9)
})

test('два судьи между собой и смещение порядка', () => {
  const a = verdicts(['b1', 'b2'], paper)
  const b = verdicts(['b1', 'g1'], paper) // расходятся на b2 и g1
  const ag = judgeAgreement(a, b)
  assert.equal(ag.common, 10)
  assert.equal(ag.share, 0.8)
  // pass-доли: a принял 8, b принял 8; pe = (8·8 + 2·2)/100 = 0.68; kappa = (0.8-0.68)/0.32
  assert.ok(Math.abs(ag.kappa! - 0.12 / 0.32) < 1e-12)
  const ob = orderBias(a, verdicts(['b1', 'b2', 'g3'], paper))
  assert.deepEqual(ob.flips, ['g3'])
  assert.equal(ob.share, 0.1)
})

test('разбор строк вердиктов: плохая строка называется по номеру', () => {
  assert.deepEqual(parseVerdicts('{"id":"a","pass":true}\n\n{"id":"b","pass":false}\n'), [{ id: 'a', pass: true }, { id: 'b', pass: false }])
  assert.throws(() => parseVerdicts('{"id":"a"}'), /строка 1/)
  assert.throws(() => parseVerdicts('x'), /строка 1/)
})

test('перемешивание детерминировано по зерну и не теряет id', () => {
  const xs = Array.from({ length: 20 }, (_, i) => i)
  assert.deepEqual(shuffled(xs, mulberry32(7)), shuffled(xs, mulberry32(7)))
  assert.deepEqual([...shuffled(xs, mulberry32(7))].sort((p, q) => p - q), xs)
})

// --- брак настоящим ffmpeg на маленькой картинке ---
const work = join(homedir(), '.cache', 'sepia-judge-agreement')
mkdirSync(work, { recursive: true })
const dir = mkdtempSync(join(work, 'test-'))
const src = join(dir, 'src')
mkdirSync(src)
for (const n of ['a', 'b', 'c']) execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=1', '-frames:v', '1', join(src, `${n}.png`)], { stdio: 'ignore' })
const out = join(dir, 'set')
const items = makeSet({ srcDir: src, outDir: out, good: 1, perKind: 1, seed: 3 })
const probe = (f: string) => execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', join(out, f)], { encoding: 'utf8' }).trim()
const by = (k: string) => items.find((i) => i.kind === k)!

test('набор: годные помечены, на каждый вид брака есть файл, манифест записан', () => {
  assert.equal(items.filter((i) => i.label === 'good').length, 1)
  assert.deepEqual(items.filter((i) => i.label === 'bad').map((i) => i.kind), DEFECTS.map((d) => d.kind))
  assert.equal(JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8')).items.length, 10)
})

test('размеры: исходник 320×240, обрезка — полоса 320×60, jpeg — jpg', () => {
  assert.equal(probe(items[0]!.file), '320,240')
  assert.equal(probe(by('crop').file), '320,60')
  assert.equal(probe(by('blur').file), '320,240')
  assert.match(by('jpeg').file, /\.jpg$/)
})

test('чёрный кадр ловит blackdetect, плоский серый — нет, но у него нулевой разброс', () => {
  const run = (f: string) => { const r = spawnSync('ffmpeg', ['-hide_banner', '-loglevel', 'info', '-loop', '1', '-t', '1', '-r', '5', '-i', join(out, f), '-vf', 'blackdetect=d=0.5:pix_th=0.1', '-f', 'null', '-'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); return r.stderr }
  assert.match(run(by('black').file), /black_start/)
  assert.doesNotMatch(run(items[0]!.file), /black_start/)
  assert.ok(grayVariance(join(out, by('flat').file)) < 1)
  assert.ok(grayVariance(join(out, items[0]!.file)) > 100)
})

test('сквозной прогон: судья-правило → отчёт; ловит чёрное и плоское, пропускает остальное', () => {
  const vs = ruleJudge(items, out)
  const s = scoreJudge(items, vs)
  const rec = Object.fromEntries(s.byKind.map((k) => [k.kind, k.recall]))
  assert.equal(rec.black, 1)
  assert.equal(rec.flat, 1)
  assert.equal(rec.blur, 0) // размытие правило не видит: поэтому и нужна полнота по видам
  assert.equal(s.tnr, 1)
  const md = renderMarkdown({ manifest: 'set/manifest.json', judge: s, targets: { tnr: 0.9, tpr: 0.8 }, meetsTargets: false, order: orderBias(vs, vs), against: judgeAgreement(vs, vs) })
  assert.match(md, /TPR/)
  assert.match(md, /не достигнута, править рубрику/)
  assert.match(md, /перевернулся на 0 из 10/)
  writeFileSync(join(dir, 'report.md'), md)
})
