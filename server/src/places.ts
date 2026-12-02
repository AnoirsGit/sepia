// Места (шаг 1д): избранные папки — таблица `places`, недавние — из `save` прошлых прогонов (отдельной таблицы нет).
import { stat } from 'node:fs/promises'
import type pg from 'pg'
import type { Place, Places } from '../../shared/types.ts'
import { GuardError, resolveIn } from './guard.ts'
import { publicRoots, type Root } from './roots.ts'

interface PlaceRow { id: string; root: string; path: string; label: string; created_at: Date }
const toPlace = (r: PlaceRow): Place => ({ id: r.id, root: r.root, path: r.path, label: r.label, createdAt: r.created_at.toISOString() })

/** В избранное идёт только существующая папка внутри корня: путь проходит guard, как любой другой. */
export async function checkPlaceDir(root: Root, path: string): Promise<void> {
  if (path === '') throw new GuardError('bad_path', 'Корень уже в списке мест; в избранное — папка внутри него.')
  const { real } = await resolveIn(root.path, path, 'read')
  if (!(await stat(real)).isDirectory()) throw new GuardError('not_found', 'Это не папка.')
}

export async function addFavourite(pool: pg.Pool, root: Root, path: string, label?: string): Promise<Place> {
  await checkPlaceDir(root, path)
  const name = (label ?? '').trim().slice(0, 80) || path.split('/').pop()!
  // Та же папка второй раз — не дубль: обновляем подпись и отдаём ту же запись.
  const { rows } = await pool.query<PlaceRow>(
    `INSERT INTO places (root, path, label) VALUES ($1, $2, $3)
     ON CONFLICT (root, path) DO UPDATE SET label = EXCLUDED.label RETURNING *`, [root.id, path, name])
  return toPlace(rows[0]!)
}

export async function deleteFavourite(pool: pg.Pool, id: string): Promise<boolean> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return false
  return (await pool.query('DELETE FROM places WHERE id = $1', [id])).rowCount === 1
}

export async function listPlaces(pool: pg.Pool | null, roots: Root[]): Promise<Places> {
  if (!pool) return { roots: publicRoots(roots), favourites: [], recent: [] }
  const known = new Map(roots.map((r) => [r.id, r]))
  const fav = await pool.query<PlaceRow>('SELECT * FROM places ORDER BY created_at DESC')
  // Недавние: куда прогоны писали, свежие сверху; корень, который из roots.json убрали, и пустая папка (сам корень) не нужны.
  const rec = await pool.query<{ root: string; dir: string; used: Date }>(
    `SELECT COALESCE(input->'save'->>'root', 'outputs') AS root, input->'save'->>'dir' AS dir, max(created_at) AS used
     FROM runs
     WHERE jsonb_typeof(input->'save') = 'object' AND COALESCE(input->'save'->>'dir', '') <> ''
     GROUP BY 1, 2 ORDER BY used DESC LIMIT 12`)
  return {
    roots: publicRoots(roots),
    favourites: fav.rows.filter((r) => known.has(r.root)).map(toPlace),
    recent: rec.rows.filter((r) => known.get(r.root)?.mode === 'rw').slice(0, 8).map((r) => ({ root: r.root, path: r.dir, usedAt: r.used.toISOString() })),
  }
}
