// Геометрия кирпича «схема»: где стоят узлы и какого они размера в коробке тела кадра. Чистый расчёт без React —
// его проверяет тест, а рисует src/remotion/SceneBricks.tsx.
import type { DiagramBrick } from '../contract.ts'
import { countLines, fitText } from './timing.ts'

/** Положение узлов схемы в коробке: чистая геометрия, чтобы её можно было проверить без браузера. */
export interface DiagramLayout {
  nodeW: number
  nodeH: number
  font: number
  pos: Map<string, { x: number; y: number }> // центр узла, в координатах схемы (до `scale`)
  transposed: boolean
  // Во сколько раз схема уменьшена, чтобы влезть: рисуется в коробке `boxW / scale × boxH / scale` и сжимается
  // целиком (svg-трансформ). 1 — влезла как есть. Уменьшенная схема лучше обрезанной: узел и стрелка видны целиком.
  scale: number
}

/** Кегль подписи стрелки в `u`: не мельче подписи под субтитрами, читается с телефона. */
export const EDGE_FONT = 2.8
// Подпись узла жирная: буква шире обычной (0,58), у Noto Sans Bold в кириллице — до 0,74, иначе «Очередь» упирается в края узла.
const BOLD_CHAR = 0.74

/**
 * Узлы растягиваются на коробку, но не дальше, чем нужно: короткая цепочка стоит по центру, а не по углам.
 * В вертикальном кадре широкая схема (ряд узлов) поворачивается в столбец: x ↔ y, порядок чтения «слева
 * направо» становится «сверху вниз». Иначе в 9:16 пять узлов в ряд — пять узких полосок с мелким текстом.
 *
 * Узел всегда вмещает свою подпись: высота — по числу строк, сколько бы их ни было (раньше считались не больше
 * трёх, и четвёртая строка вылезала за рамку). Не влезает и так — схема раскладывается в коробке побольше и
 * уменьшается целиком (`scale`).
 */
export function layoutDiagram(brick: DiagramBrick, boxW: number, boxH: number, u: number, wide: boolean): DiagramLayout {
  let scale = 1
  let L = place(brick, boxW, boxH, u, wide)
  // Каждый шаг увеличивает виртуальную коробку на столько, на сколько схема не влезла; узлы растут медленнее коробки
  // (у них потолок ширины и кегля), поэтому за несколько шагов схема сходится.
  for (let i = 0; i < 20 && (L.needW > boxW / scale + 0.5 || L.needH > boxH / scale + 0.5); i++) {
    scale *= Math.max(0.5, Math.min(1, ((boxW / scale) / L.needW) * 0.99, ((boxH / scale) / L.needH) * 0.99))
    L = place(brick, boxW / scale, boxH / scale, u, wide)
  }
  return { nodeW: L.nodeW, nodeH: L.nodeH, font: L.font, pos: L.pos, transposed: L.transposed, scale }
}

function place(brick: DiagramBrick, boxW: number, boxH: number, u: number, wide: boolean) {
  // Поле на полрамки меньше коробки: обводка узла и свечение цикла не срезаются краем.
  const margin = u * 1.2
  const w = boxW - 2 * margin
  const h = boxH - 2 * margin
  const xs0 = brick.nodes.map((n) => n.x)
  const ys0 = brick.nodes.map((n) => n.y)
  const spanOf = (v: number[]) => Math.max(...v) - Math.min(...v)
  const transposed = !wide && spanOf(xs0) > spanOf(ys0)
  const nodes = brick.nodes.map((n) => ({ id: n.id, label: n.label, x: transposed ? n.y : n.x, y: transposed ? n.x : n.y }))
  const xs = nodes.map((n) => n.x)
  const ys = nodes.map((n) => n.y)
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
  const cols = new Set(xs).size
  const rows = new Set(ys).size
  // Промежуток между узлами — не меньше, чем нужно подписи стрелки и самой стрелке: иначе в узком кадре подпись
  // ляжет на узлы, а стрелки не станет видно. Подпись горизонтальной стрелки мерится по ширине.
  const at = new Map(nodes.map((n) => [n.id, n]))
  const labelW = (label: string | null) => (label === null ? 0 : label.length * EDGE_FONT * u * 0.58 + u * 2)
  const across = brick.edges.filter((e) => at.get(e.from)!.y === at.get(e.to)!.y)
  const gapX = Math.max(u * 7, ...across.map((e) => labelW(e.label) + u * 5))
  // По вертикали подпись стоит сбоку от стрелки (SceneBricks.tsx), высота ей не нужна: хватает места на стрелку.
  const gapY = u * 4.5
  let nodeW = Math.min((w - gapX * (cols - 1)) / cols, cols === 1 ? Math.min(w * 0.8, u * 70) : u * 48)
  nodeW = Math.max(nodeW, u * 16)
  const rowBudget = Math.min((h - gapY * (rows - 1)) / rows, u * 24)
  const MAXF = u * (wide ? 5 : 5.6)
  const MINF = u * 3
  const pad = u * 3
  let font = Math.min(...nodes.map((n) => fitText(n.label, nodeW - pad, rowBudget - u * 2.4, MAXF, MINF, 1.12, BOLD_CHAR)))
  const heightAt = (f: number) => Math.max(u * 10, Math.max(...nodes.map((n) => countLines(n.label, nodeW - pad, f, BOLD_CHAR))) * f * 1.12 + u * 3)
  while (font > MINF && heightAt(font) > rowBudget) font -= u * 0.2
  font = Math.max(font, MINF)
  const nodeH = heightAt(font)
  // Поле схемы: не шире и не выше, чем нужно узлам с разумными промежутками, но и не теснее самих узлов.
  const tightW = cols * nodeW + (cols - 1) * gapX
  const tightH = rows * nodeH + (rows - 1) * gapY
  const areaW = Math.max(tightW, Math.min(w, cols * nodeW + (cols - 1) * Math.max(gapX, u * 16)))
  const areaH = Math.max(tightH, Math.min(h, rows * nodeH + (rows - 1) * Math.max(gapY, u * (wide ? 14 : 16))))
  const offX = margin + (w - areaW) / 2
  const offY = margin + (h - areaH) / 2
  const pos = new Map<string, { x: number; y: number }>()
  for (const n of nodes) {
    const nx = x1 - x0 < 1e-9 ? 0.5 : (n.x - x0) / (x1 - x0)
    const ny = y1 - y0 < 1e-9 ? 0.5 : (n.y - y0) / (y1 - y0)
    pos.set(n.id, { x: offX + nodeW / 2 + nx * (areaW - nodeW), y: offY + nodeH / 2 + ny * (areaH - nodeH) })
  }
  return { nodeW, nodeH, font, pos, transposed, needW: tightW + 2 * margin, needH: tightH + 2 * margin }
}

/** Путь стрелки: от края узла до края узла; `control` — вершина дуги (квадратичная кривая), null — прямая. */
export interface EdgeRoute {
  x1: number
  y1: number
  x2: number
  y2: number
  control: { x: number; y: number } | null
  label: { x: number; y: number; side: 1 | -1 } // где подпись: у середины; side — в какую сторону от линии
}

/**
 * Куда идёт стрелка. Прямая, если по пути нет чужих узлов; иначе — дуга в сторону, достаточно широкая, чтобы обойти
 * их (в столбце возврат «c → a» шёл прямо под «b» и пропадал за ним). Стрелки туда и обратно между одними узлами
 * разводятся в стороны, иначе легли бы одна на другую.
 */
export function edgeRoute(L: DiagramLayout, brick: DiagramBrick, from: string, to: string, u: number): EdgeRoute {
  const a = L.pos.get(from)!
  const b = L.pos.get(to)!
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = Math.hypot(dx, dy) || 1
  const [ux, uy] = [dx / len, dy / len]
  // Сколько от центра узла до его края по направлению (vx, vy) — плюс зазор до стрелки.
  const edge = (vx: number, vy: number) => Math.min(vx === 0 ? Infinity : L.nodeW / 2 / Math.abs(vx), vy === 0 ? Infinity : L.nodeH / 2 / Math.abs(vy)) + u * 0.8
  const others = [...L.pos.entries()].filter(([id]) => id !== from && id !== to).map(([, p]) => p)
  const hits = (x: number, y: number) => others.some((p) => Math.abs(x - p.x) < L.nodeW / 2 + u && Math.abs(y - p.y) < L.nodeH / 2 + u)
  const blocked = Array.from({ length: 41 }, (_, i) => i / 40).some((t) => hits(a.x + dx * t, a.y + dy * t))
  // Перпендикуляр вправо от направления; для вертикальной стрелки это сторона справа, где у стрелок и подпись.
  const [px, py] = [-uy, ux]
  const side: 1 | -1 = 1
  if (!blocked) {
    const twin = brick.edges.some((e) => e.from === to && e.to === from)
    const off = twin ? u * 1.4 : 0
    const [ox, oy] = [px * off, py * off]
    const c = edge(ux, uy)
    const r = { x1: a.x + ux * c + ox, y1: a.y + uy * c + oy, x2: b.x - ux * (c + u * 0.4) + ox, y2: b.y - uy * (c + u * 0.4) + oy }
    return { ...r, control: null, label: { x: (r.x1 + r.x2) / 2, y: (r.y1 + r.y2) / 2, side } }
  }
  // Вершина дуги отходит от линии центров на полширины узла с запасом; не хватило — шире, пока дуга не чиста.
  let clear = Math.abs(px) * (L.nodeW / 2) + Math.abs(py) * (L.nodeH / 2) + u * 3
  for (let k = 0; k < 8; k++) {
    const mx = (a.x + b.x) / 2
    const my = (a.y + b.y) / 2
    // Вершина кривой (t = 0,5) лежит на полпути от середины к управляющей точке: точку ставим вдвое дальше.
    const control = { x: mx + px * clear * 2 * side, y: my + py * clear * 2 * side }
    const va = norm(control.x - a.x, control.y - a.y)
    const vb = norm(control.x - b.x, control.y - b.y)
    const ca = edge(va[0], va[1])
    const cb = edge(vb[0], vb[1]) + u * 0.4
    const r = { x1: a.x + va[0] * ca, y1: a.y + va[1] * ca, x2: b.x + vb[0] * cb, y2: b.y + vb[1] * cb }
    const at = (t: number) => {
      const q = (p: number, c: number, e: number) => (1 - t) ** 2 * p + 2 * (1 - t) * t * c + t ** 2 * e
      return [q(r.x1, control.x, r.x2), q(r.y1, control.y, r.y2)] as const
    }
    const clean = Array.from({ length: 41 }, (_, i) => i / 40).every((t) => !hits(...at(t)))
    if (clean || k === 7) {
      const [lx, ly] = at(0.5)
      return { ...r, control, label: { x: lx, y: ly, side } }
    }
    clear += u * 3
  }
  throw new Error('недостижимо')
}

function norm(x: number, y: number): [number, number] {
  const l = Math.hypot(x, y) || 1
  return [x / l, y / l]
}
