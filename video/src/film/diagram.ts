// Геометрия кирпича «схема»: где стоят узлы и какого они размера в коробке тела кадра. Чистый расчёт без React —
// его проверяет тест, а рисует src/remotion/SceneBricks.tsx.
import type { DiagramBrick } from '../contract.ts'
import { countLines, fitText } from './timing.ts'

/** Положение узлов схемы в коробке: чистая геометрия, чтобы её можно было проверить без браузера. */
export interface DiagramLayout {
  nodeW: number
  nodeH: number
  font: number
  pos: Map<string, { x: number; y: number }> // центр узла
  transposed: boolean
}

/**
 * Узлы растягиваются на коробку, но не дальше, чем нужно: короткая цепочка стоит по центру, а не по углам.
 * В вертикальном кадре широкая схема (ряд узлов) поворачивается в столбец: x ↔ y, порядок чтения «слева
 * направо» становится «сверху вниз». Иначе в 9:16 пять узлов в ряд — пять узких полосок с мелким текстом.
 */
/** Кегль подписи стрелки в `u`: не мельче подписи под субтитрами, читается с телефона. */
export const EDGE_FONT = 2.8
// Подпись узла жирная: буква шире обычной (0,58), у Noto Sans Bold в кириллице — до 0,74, иначе «Очередь» упирается в края узла.
const BOLD_CHAR = 0.74

export function layoutDiagram(brick: DiagramBrick, boxW: number, boxH: number, u: number, wide: boolean): DiagramLayout {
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
  const heightAt = (f: number) => Math.max(u * 10, Math.max(...nodes.map((n) => Math.min(3, countLines(n.label, nodeW - pad, f, BOLD_CHAR)))) * f * 1.12 + u * 3)
  while (font > MINF && heightAt(font) > rowBudget) font -= u * 0.2
  const nodeH = Math.min(heightAt(font), Math.max(rowBudget, u * 8))
  // Поле схемы: не шире и не выше, чем нужно узлам с разумными промежутками.
  const areaW = Math.min(w, cols * nodeW + (cols - 1) * Math.max(gapX, u * 16))
  const areaH = Math.min(h, rows * nodeH + (rows - 1) * Math.max(gapY, u * (wide ? 14 : 16)))
  const offX = margin + (w - areaW) / 2
  const offY = margin + (h - areaH) / 2
  const pos = new Map<string, { x: number; y: number }>()
  for (const n of nodes) {
    const nx = x1 - x0 < 1e-9 ? 0.5 : (n.x - x0) / (x1 - x0)
    const ny = y1 - y0 < 1e-9 ? 0.5 : (n.y - y0) / (y1 - y0)
    pos.set(n.id, { x: offX + nodeW / 2 + nx * (areaW - nodeW), y: offY + nodeH / 2 + ny * (areaH - nodeH) })
  }
  return { nodeW, nodeH, font, pos, transposed }
}

