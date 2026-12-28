// Слова диктора: разбор «say», поиск места по словам, время слов — из озвучки или на глаз по длине текста.
import { FilmError } from "./film.ts";

/** Слово на шкале. line — номер фразы в «say», hl — подсветить в субтитрах, dash — после слова в тексте стоит тире. */
export type Word = { w: string; start: number; end: number; line: number; hl?: boolean; dash?: boolean };
export type Said = { w: string; n: string; line: number; hl?: boolean; dash?: boolean };

export const norm = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");

/** Фразы сцены → слова. `**два слова**` помечает оба; одиночные знаки приклеиваются к соседнему слову. */
export function tokens(say: string[]): Said[] {
  const out: Said[] = [];
  say.forEach((text, line) => {
    let hl = false;
    for (const raw of text.split(/\s+/).filter(Boolean)) {
      const marks = raw.split("**").length - 1;
      const on = hl || marks > 0;
      if (marks % 2) hl = !hl;
      const w = raw.replaceAll("**", "");
      if (!norm(w)) {
        const last = out.at(-1);
        if (/^[—–-]+$/.test(w)) { if (last && last.line === line) last.dash = true; }
        else if (last && w) last.w += w;
        continue;
      }
      out.push({ w, n: norm(w), line, ...(on ? { hl: true } : {}) });
    }
  });
  return out;
}

export type Spot = { index: number; end: boolean };
/** «слова», «слова#2», «слова>» → номер слова. Не нашлось — причина строкой. */
export function find(said: { n: string }[], at: string): Spot | string {
  const end = at.trimEnd().endsWith(">"), [phrase = "", nth] = at.trimEnd().replace(/>$/, "").split("#");
  const want = phrase.split(/\s+/).map(norm).filter(Boolean), n = nth === undefined ? 1 : Number(nth);
  if (!want.length) return `«${at}» — здесь нет ни одного слова`;
  if (!Number.isInteger(n) || n < 1) return `«${at}» — после # нужен номер вхождения`;
  const hits: number[] = [];
  for (let i = 0; i + want.length <= said.length; i++) if (want.every((x, k) => said[i + k]!.n === x)) hits.push(i);
  if (!hits.length) return `слов «${phrase.trim()}» диктор в этой сцене не говорит`;
  const hit = hits[n - 1];
  if (hit === undefined) return `«${phrase.trim()}» звучит ${hits.length} раз, а нужно вхождение №${n}`;
  return { index: end ? hit + want.length - 1 : hit, end };
}

const RATE = 15; // знаков в секунду: спокойная речь
/** Время слов без озвучки: по длине текста, с паузами на знаках. */
export function guess(said: Said[]): Word[] {
  let t = 0;
  return said.map(({ w, line, hl, dash }, i) => {
    const start = t, end = start + Math.max(0.14, (w.length + 1) / RATE);
    const stop = /[.!?…]["»)]?$/.test(w), soft = /[,:;]$/.test(w) || dash, next = said[i + 1];
    t = end + (stop ? 0.42 : soft ? 0.18 : 0) + (next && next.line !== line ? 0.16 : 0);
    return { w, start: +start.toFixed(3), end: +end.toFixed(3), line, ...(hl ? { hl } : {}), ...(dash ? { dash } : {}) };
  });
}

/** Время слов из озвучки. Слова обязаны совпасть с текстом: иначе детали встанут не на своих словах. */
export function timed(scene: string, said: Said[], voice: { w: string; start: number; end: number }[]): Word[] {
  const heard = voice.filter((x) => norm(x.w));
  const k = said.findIndex((x, i) => !heard[i] || norm(heard[i].w) !== x.n);
  if (k >= 0 || heard.length !== said.length) {
    const i = k < 0 ? said.length : k;
    throw new FilmError([`сцена ${scene}: озвучка не от этого текста, слово ${i + 1}: в тексте «${said[i]?.w ?? "конец"}», в озвучке «${heard[i]?.w ?? "конец"}»`]);
  }
  return said.map(({ w, line, hl, dash }, i) => ({ w, start: heard[i]!.start, end: heard[i]!.end, line, ...(hl ? { hl } : {}), ...(dash ? { dash } : {}) }));
}
