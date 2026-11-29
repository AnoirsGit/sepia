// «Этот лучше»: у файла прогона отмечен один вариант. Хранится в браузере, ключ — прогон (внутри — файл).

export type Stars = Record<string, string>

export const starStorageKey = (runId: string) => `sepia.stars.${runId}`

export function parseStars(raw: string | null): Stars {
  if (!raw) return {}
  try {
    const v: unknown = JSON.parse(raw)
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {}
    return Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'string')) as Stars
  } catch {
    return {}
  }
}

/** Нажатие на звезду: на другом варианте — переносит звезду, на том же — снимает. */
export function toggleStar(stars: Stars, file: string, variant: string): Stars {
  const next = { ...stars }
  if (next[file] === variant) delete next[file]
  else next[file] = variant
  return next
}

// localStorage может быть закрыт (частная вкладка, запрет) — тогда звёзды живут до закрытия страницы.
export function loadStars(runId: string): Stars {
  try { return parseStars(localStorage.getItem(starStorageKey(runId))) } catch { return {} }
}
export function saveStars(runId: string, stars: Stars): void {
  try { localStorage.setItem(starStorageKey(runId), JSON.stringify(stars)) } catch { /* ничего: звёзды останутся в памяти страницы */ }
}
