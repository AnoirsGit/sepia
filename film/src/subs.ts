// Субтитры: слова → плашки по две-четыре слова и файл srt. Плашка не рвёт фразу там, где на слух паузы нет:
// после предлога, внутри составного числа, перед коротким хвостом с «не».
import type { Word } from "./words.ts";

export type Plate = { from: number; to: number; words: { t: string; tail: string; hl: boolean }[] };

const GAP = 0.3; // пауза, на которой плашка рвётся, с
const HANG = 0.3; // сколько плашка висит после последнего слова, с
const LEAD = 0.06; // насколько раньше слова она появляется, с

const key = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}]+/gu, "");
const GLUE = new Set("и а но в во на с со к ко у о об от за по из до для не ни то что чем как или без под над при про же это the a an of to in on and or is".split(" "));
const NUMBER = /^(\d+|од(ин|на|но|ну|ного|ной)|дв(а|е|ух|умя|ум)|тр(и|ех|ем)|четыр(е|ех|ем)|(пят|шест|сем|восем|девят|десят)ь|(пят|шест|сем|восьм|девят|десят)и|(\p{L}+на|два|три)дцат[ьи]|сорока?|\p{L}+десяти?|девяност[оа]|ст[оа]|двести|триста|четыреста|(пять|шесть|семь|восемь|девять)сот|тысяч[аиу]?|(миллион|миллиард)(а|ов)?)$/u;
const stops = (w: string) => /[.!?:;…]["»)]?$/.test(w);
const size = (ws: Word[]) => ws.reduce((n, w) => n + w.w.length + 1 + (w.dash ? 2 : 0), -1);
const isNumber = (a: Word, b: Word) => NUMBER.test(key(a.w)) && NUMBER.test(key(b.w)) && !/[.,!?:;]$/.test(a.w);

/** Фраза — до конца предложения, двоеточия или паузы. */
export function phrases(words: Word[]): Word[][] {
  const out: Word[][] = [];
  let cur: Word[] = [];
  words.forEach((w, i) => {
    cur.push(w);
    const next = words[i + 1];
    if (!next || stops(w.w) || (next.start - w.end > GAP && !isNumber(w, next))) { out.push(cur); cur = []; }
  });
  return out;
}

/** Цена разреза между словами: чем больше, тем хуже читается. */
const cut = (ph: Word[], i: number): number => {
  const a = ph[i - 1]!, b = ph[i]!, rest = ph.length - i;
  return (isNumber(a, b) ? 60 : 0) + (GLUE.has(key(a.w)) && !/[.,]$/.test(a.w) ? 25 : 0) + (["не", "нет", "ни"].includes(key(b.w)) && rest <= 2 ? 25 : 0) - (/,$/.test(a.w) ? 8 : 0) - (a.dash ? 8 : 0);
};

/** Фраза → плашки: лучший набор разрезов, а не первый подходящий. */
function split(ph: Word[], maxWords: number, maxChars: number): Word[][] {
  const best: { cost: number; from: number }[] = [{ cost: 0, from: 0 }];
  for (let j = 1; j <= ph.length; j++) {
    let top = { cost: Infinity, from: j - 1 };
    for (let i = j - 1; i >= 0 && j - i <= maxWords + 1; i--) {
      const part = ph.slice(i, j), over = Math.max(0, size(part) - maxChars) + (part.length > maxWords ? 6 : 0);
      if (over > 8 && part.length > 1) break;
      const slack = 1 - Math.min(1, size(part) / maxChars), quick = part.at(-1)!.end - part[0]!.start < 0.4 ? 10 : 0;
      const cost = best[i]!.cost + 6 + slack * slack * 10 + over * 3 + quick + (i ? cut(ph, i) : 0);
      if (cost < top.cost) top = { cost, from: i };
    }
    best.push(top);
  }
  const out: Word[][] = [];
  for (let j = ph.length; j > 0; j = best[j]!.from) out.unshift(ph.slice(best[j]!.from, j));
  return out;
}

export function plates(words: Word[], format: "16x9" | "9x16", limit = 0): Plate[] {
  const tall = format === "9x16", maxWords = limit || (tall ? 3 : 4), maxChars = limit ? limit * 7 : tall ? 15 : 24;
  const parts = phrases(words).flatMap((ph) => split(ph, maxWords, maxChars));
  return parts.map((c, i) => {
    const next = parts[i + 1], to = c.at(-1)!.end + HANG;
    return {
      from: +Math.max(0, c[0]!.start - LEAD).toFixed(3),
      to: +(next ? Math.min(to, next[0]!.start - LEAD) : to).toFixed(3),
      words: c.map((w, k) => {
        const last = k === c.length - 1, tail = /[.,:;]*$/.exec(w.w)![0];
        // знак после слова остаётся белым; точка и запятая в конце плашки не нужны
        return { t: w.w.slice(0, w.w.length - tail.length), tail: (last ? "" : tail) + (w.dash && !last ? " —" : ""), hl: !!w.hl || /\d/.test(w.w) };
      }),
    };
  });
}

const stamp = (t: number) => {
  const ms = Math.round(t * 1000), p = (n: number, k = 2) => String(n).padStart(k, "0");
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};
/** Субтитры файлом: до двух строк по 42 знака, разрыв — на конце фразы. */
export function srt(words: Word[]): string {
  const blocks: Word[][] = [];
  let cur: Word[] = [];
  const flush = () => { if (cur.length) blocks.push(cur); cur = []; };
  for (const ph of phrases(words)) {
    if (cur.length && (size(cur) + size(ph) + 1 > 80 || ph[0]!.start - cur.at(-1)!.end > 0.6)) flush();
    for (const w of ph) { if (cur.length && size([...cur, w]) > 82) flush(); cur.push(w); }
    if (/[.?!]$/.test(cur.at(-1)!.w) && size(cur) > 40) flush();
  }
  flush();
  return blocks.map((b, i) => {
    const text = b.map((w) => w.w + (w.dash ? " —" : "")), all = text.join(" ");
    let k = text.length;
    if (all.length > 42) for (let n = 1, best = Infinity; n < text.length; n++) { const d = Math.abs(text.slice(0, n).join(" ").length - all.length / 2); if (d < best) { best = d; k = n; } }
    const lines = [text.slice(0, k).join(" "), text.slice(k).join(" ")].filter(Boolean).join("\n");
    const to = Math.min(b.at(-1)!.end + HANG, blocks[i + 1]?.[0]!.start ?? Infinity);
    return `${i + 1}\n${stamp(b[0]!.start)} --> ${stamp(to)}\n${lines}\n`;
  }).join("\n");
}
