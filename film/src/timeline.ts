// Шкала: описание + время слов → сцены, ступени и детали в секундах. Границы сцен — целые кадры; звук и картинка
// собираются по одним и тем же числам, поэтому разъехаться им негде.
import { FilmError, SUBS_COLORS, type Beat, type Film, type Item, type Look } from "./film.ts";
import { plates, type Plate } from "./subs.ts";
import { find, guess, timed, tokens, type Word } from "./words.ts";

export const FPS = 30;
/** Тишина вокруг речи, секунды: перед первой сценой, перед остальными, после каждой, после последней, перебивка без слов. */
export const START = 1.5, HEAD = 0.3, HOLD = 0.6, TAIL = 2, CARD = 1.8;

export type Format = "16x9" | "9x16";
export type TScene = {
  id: string; chapter: number; title: string; background: string; kind: "beats" | "component" | "clip" | "card";
  start: number; end: number;
  /** секунда сцены, на которой стоит начало дорожки голоса */
  head: number;
  /** длина дорожки голоса, 0 — речи нет */
  voice: number;
  /** до этой секунды стоит заставка с названием (только первая сцена) */
  opening: number;
  beats: (Beat<number> & { from: number; to: number })[];
  component?: string; clip?: string; cues: Record<string, number>;
};
export type Timeline = {
  fps: number; total: number; format: Format; title: string; brand: string; unit: string; about: string; chapters: string[];
  look: Required<Omit<Look, "subsFont" | "accent">> & { subsFont: string; accent: string };
  scenes: TScene[]; subs: Plate[]; loops: Record<string, number>;
};
/** Озвучка сцены: слова в секундах от начала дорожки и её длина. */
export type Voice = { words: { w: string; start: number; end: number }[]; dur: number };
export type Sources = { voice?: Record<string, Voice>; clips?: Record<string, number>; loops?: Record<string, number> };

const frames = (sec: number) => Math.round(sec * FPS);
export const lookOf = (film: Film, format: Format): Timeline["look"] => {
  const l = film.look ?? {};
  return {
    subs: l.subs ?? true, subsSize: l.subsSize ?? 100, subsColor: SUBS_COLORS[l.subsColor ?? "yellow"] ?? l.subsColor!, subsWords: l.subsWords ?? 0,
    subsFont: l.subsFont ?? "", lufs: l.lufs ?? (format === "9x16" ? -16 : -14), accent: l.accent ?? "", opening: l.opening ?? true, frame: l.frame ?? true,
  };
};

export function buildTimeline(film: Film, format: Format, src: Sources = {}): { tl: Timeline; words: Word[] } {
  const bad: string[] = [], look = lookOf(film, format), scenes: TScene[] = [], all: Word[] = [];
  let at = 0;
  film.scenes.forEach((s, i) => {
    const where = `сцена ${s.id}`, first = i === 0, last = i === film.scenes.length - 1;
    const said = tokens(s.say ?? []), heard = src.voice?.[s.id];
    if (src.voice && said.length && !heard) bad.push(`${where}: в озвучке нет этой сцены`);
    let rel: Word[] = [];
    try { rel = said.length ? (heard ? timed(s.id, said, heard.words) : guess(said)) : []; }
    catch (e) { if (!(e instanceof FilmError)) throw e; bad.push(...e.problems); rel = guess(said); }
    const voice = rel.length ? heard?.dur ?? rel.at(-1)!.end + 0.1 : 0;
    const clip = s.clip ? src.clips?.[s.clip] : undefined;
    if (s.clip && clip === undefined) bad.push(`${where}: нет клипа «${s.clip}» в папке ролика`);
    // клип задаёт длину сцены сам; речь в такой сцене — только слова для субтитров, поэтому звучит с нулевой секунды
    const head = s.clip ? 0 : voice ? (first ? START : HEAD) : 0;
    const len = s.clip ? frames(clip ?? 1) : Math.max(1, frames(voice ? head + voice + (s.hold ?? HOLD) + (last && s.hold === undefined ? TAIL : 0) : s.hold ?? CARD));
    const words = rel.map((w) => ({ ...w, start: +(w.start + head).toFixed(3), end: +(w.end + head).toFixed(3) }));
    const end = len / FPS;

    /** слова → секунда сцены; ошибку кладёт в общий список */
    const when = (cue: string, what: string): number => {
      const hit = find(said, cue);
      if (typeof hit === "string") { bad.push(`${where}, ${what}: ${hit}`); return 0; }
      const w = words[hit.index]!;
      return hit.end ? w.end : w.start;
    };
    let from = 0;
    const beats = (s.beats ?? []).map((b, j) => {
      const what = `ступень ${j + 1}`, to = b.until === undefined ? end : when(b.until, `${what}, until`);
      if (b.until !== undefined && to <= from) bad.push(`${where}, ${what}: слова «${b.until}» звучат раньше, чем ступень началась`);
      const out = { from, to, items: b.items.map((it, k) => itemAt(it, (cue, field) => {
        const t = when(cue, `${what}, деталь ${k + 1}, ${field}`);
        if (t && (t < from - 1e-6 || t > to + 1e-6)) bad.push(`${where}, ${what}, деталь ${k + 1}: «${cue}» звучит вне этой ступени`);
        return t;
      })) };
      from = to;
      return out;
    });
    const cues: Record<string, number> = {};
    for (const [name, cue] of Object.entries(s.cues ?? {})) cues[name] = when(cue, `cues.${name}`);
    if (voice) cues._voiceEnd = +(head + voice).toFixed(3);
    const cueTimes = beats.flatMap((b) => b.items.flatMap(times)).filter((t) => t > 0);
    const opening = first && look.opening && s.opening !== false && !s.clip && !s.card ? Math.min(4, Math.max(2, cueTimes.length ? Math.min(...cueTimes) : 4)) : 0;
    scenes.push({
      id: s.id, chapter: s.chapter ?? 0, title: s.title ?? "", background: s.background ?? "grid",
      kind: s.component ? "component" : s.clip ? "clip" : s.card ? "card" : "beats",
      start: at / FPS, end: (at + len) / FPS, head, voice, opening, beats, cues,
      ...(s.component ? { component: s.component } : {}), ...(s.clip ? { clip: s.clip } : {}),
    });
    all.push(...words.map((w) => ({ ...w, start: +(w.start + at / FPS).toFixed(3), end: +(w.end + at / FPS).toFixed(3), line: all.length ? w.line + 1000 * i : w.line })));
    at += len;
  });
  if (bad.length) throw new FilmError(bad);
  const shown = spell(all, film.spell ?? {}, film.highlight ?? []);
  return {
    tl: {
      fps: FPS, total: at / FPS, format, title: film.title, brand: film.brand ?? "", unit: film.unit ?? "", about: film.about ?? "", chapters: film.chapters ?? [],
      look, scenes, subs: look.subs ? plates(shown, format, look.subsWords) : [], loops: src.loops ?? {},
    },
    words: shown,
  };
}

const EMPTY = 2.5;
/** Замечания: собрать можно, но зритель это заметит. */
export function notes(tl: Timeline): string[] {
  const out: string[] = [];
  for (const s of tl.scenes) s.beats.forEach((b, i) => {
    const from = i ? b.from : s.opening, first = Math.min(...b.items.map((it) => firstAt(it) ?? from));
    if (first - from > EMPTY) out.push(`сцена ${s.id}, ступень ${i + 1}: ${(first - from).toFixed(1)} с в кадре пусто — поставь деталь на более ранние слова`);
  });
  return out;
}
/** Когда в детали появляется первое: у списка без своего «at» — первая строка. */
function firstAt(it: Item<number>): number | undefined {
  const parts = it.type === "cards" ? it.cards : it.type === "rows" ? it.rows : it.type === "list" ? it.items : it.type === "chips" ? it.chips : it.type === "flow" ? it.nodes : [];
  const inner = parts.length ? (parts.some((p) => p.at === undefined) ? undefined : Math.min(...parts.map((p) => p.at!))) : undefined;
  return it.at === undefined ? inner : Math.max(it.at, inner ?? 0);
}

type Resolve = (cue: string, field: string) => number;
/** Все времена внутри детали: слова → секунды. Прочие поля — как есть. */
function itemAt(it: Item, at: Resolve): Item<number> {
  const walk = (x: unknown, path: string): unknown => {
    if (Array.isArray(x)) return x.map((y, i) => walk(y, `${path} ${i + 1}`));
    if (typeof x !== "object" || x === null) return x;
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, typeof v === "string" && (k === "at" || k === "until" || k === "strike" || k === "markAt") ? at(v, path ? `${path}.${k}` : k) : walk(v, k)]));
  };
  return walk(it, "") as Item<number>;
}
const times = (x: unknown): number[] => {
  if (Array.isArray(x)) return x.flatMap(times);
  if (typeof x !== "object" || x === null) return [];
  return Object.entries(x).flatMap(([k, v]) => (k === "at" && typeof v === "number" ? [v] : times(v)));
};

/** Как слово пишется на экране, если для голоса оно записано по звуку: «докер» → Docker. Пустая замена убирает слово. */
export function spell(words: Word[], table: Record<string, string>, highlight: string[]): Word[] {
  const key = (s: string) => s.toLowerCase().replace(/ё/g, "е").replace(/[^\p{L}\p{N}_]+/gu, "");
  const map = new Map(Object.entries(table).map(([k, v]) => [key(k), v])), hot = new Set(highlight.map(key)), out: Word[] = [];
  for (const w of words) {
    const to = map.get(key(w.w)), tail = /[.,:;!?…]*$/.exec(w.w)![0];
    const hl = w.hl || hot.has(key(w.w)) || (to !== undefined && hot.has(key(to)));
    if (to === "") { const p = out.at(-1); if (p) { p.w = p.w.replace(/[.,:;!?…]*$/, "") + tail; p.end = w.end; if (w.dash) p.dash = true; } continue; }
    out.push({ ...w, w: to === undefined ? w.w : to + tail, ...(hl ? { hl: true } : {}) });
  }
  return out;
}
