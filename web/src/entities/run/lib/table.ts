import type { Row, Tile } from './rows'

// Лента как таблица «файл × вариант»: строки — файлы, первый столбец — оригинал, дальше по столбцу на вариант.
// Чистая раскладка поверх рядов `buildRows`, без DOM.

export interface TableCol { cid: string; label: string }
export interface TableRow { name: string; title: string; orig: Tile; cells: Array<Tile | null> }
export interface TableLayout { cols: TableCol[]; rows: TableRow[] }

/** Сколько вариантов у ряда: все плитки, кроме оригинала. */
const variantsIn = (r: Row) => r.tiles.filter((t) => t.cid !== 'orig').length

/**
 * Нужна ли таблица: у каждого ряда есть оригинал (прогон по файлам; ряд сидов оригинала не имеет), и файлов больше
 * одного или вариантов больше одного. Один файл × один вариант остаётся прежней раскладкой — одна крупная картинка.
 */
export function wantsTable(rows: Row[]): boolean {
  if (!rows.length || !rows.every((r) => r.tiles[0]?.cid === 'orig')) return false
  return rows.length > 1 || variantsIn(rows[0]!) > 1
}

/**
 * Ряды → таблица, или null, если таблица не нужна. Столбцы — объединение вариантов по порядку первого появления
 * (у каждого файла они одни и те же); если у файла варианта нет (шаг не создан), в ячейке `null`.
 */
export function tableLayout(rows: Row[]): TableLayout | null {
  if (!wantsTable(rows)) return null
  const cols: TableCol[] = []
  for (const r of rows) for (const t of r.tiles) if (t.cid !== 'orig' && !cols.some((c) => c.cid === t.cid)) cols.push({ cid: t.cid, label: t.label })
  return {
    cols,
    rows: rows.map((r) => ({ name: r.name, title: r.title, orig: r.tiles[0]!, cells: cols.map((c) => r.tiles.find((t) => t.cid === c.cid) ?? null) })),
  }
}
