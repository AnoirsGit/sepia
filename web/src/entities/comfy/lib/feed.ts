import type { ComfyBatch } from '@contract'

/** Дописать страницу к уже показанному: пачка, продолжившаяся на новой странице, склеивается, повторов нет. */
export function appendBatches(have: ComfyBatch[], more: ComfyBatch[]): ComfyBatch[] {
  const out = have.map((b) => ({ ...b, items: [...b.items] }))
  for (const b of more) {
    const same = out.find((x) => x.folder === b.folder && Math.abs(Date.parse(x.items[x.items.length - 1]!.mtime) - Date.parse(b.items[0]!.mtime)) <= 30_000)
    const seen = new Set(out.flatMap((x) => x.items.map((i) => i.fsItem)))
    const fresh = b.items.filter((i) => !seen.has(i.fsItem))
    if (!fresh.length) continue
    if (same) same.items.push(...fresh)
    else out.push({ ...b, items: fresh })
  }
  return out
}

/** Файл из адреса главного экрана: `pc=comfy/портреты/a.png` → корень, папка и имя. Нет корня или имени — null. */
export function parsePc(pc: string | null): { root: string; dir: string; name: string } | null {
  if (!pc) return null
  const parts = pc.split('/')
  if (parts.length < 2 || parts.some((p) => !p)) return null
  return { root: parts[0]!, dir: parts.slice(1, -1).join('/'), name: parts[parts.length - 1]! }
}
