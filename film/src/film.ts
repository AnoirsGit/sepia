// Описание ролика: типы и разбор. Ошибки собираются списком, чтобы починить описание за один заход, а не по одной.
// Лишнее поле — тоже ошибка: опечатка в имени поля иначе молча пропадёт из кадра.
export const TONES = ["text", "dim", "amber", "red", "green"] as const;
export type Tone = (typeof TONES)[number];
/** Слова диктора, на которых что-то происходит. В описании — строка, в шкале — секунда от начала сцены. */
export type At = string;

export type Row<A = At> = { label: string; value?: string; note?: string; tone?: Tone; at?: A };
export type Card<A = At> = { title: string; value?: string; text?: string; tone?: Tone; at?: A; mark?: "ok" | "fail"; markAt?: A };
export type Line<A = At> = { text: string; tone?: Tone; at?: A };
type Base<A> = { at?: A; until?: A };
export type Item<A = At> = Base<A> &
  (
    | { type: "title"; text: string; sub?: string; tone?: Tone }
    | { type: "text"; text: string; size?: "s" | "m" | "l"; tone?: Tone; mono?: boolean }
    | { type: "big"; text: string; label?: string; count?: boolean; strike?: A; tone?: Tone }
    | { type: "cards"; cards: Card<A>[] }
    | { type: "rows"; rows: Row<A>[] }
    | { type: "list"; items: Line<A>[]; numbered?: boolean }
    | { type: "code"; text: string; lang?: string; file?: string; hot?: { lines: number[]; at?: A }[] }
    | { type: "plaque"; text: string; sub?: string; tone?: Tone }
    | { type: "chips"; chips: Line<A>[] }
    | { type: "flow"; nodes: Line<A>[] }
    | { type: "image"; src: string; caption?: string }
  );
export type Beat<A = At> = { until?: A; items: Item<A>[] };
export type Scene = {
  id: string; chapter?: number; title?: string; background?: string; say?: string[]; beats?: Beat[];
  component?: string; cues?: Record<string, At>; clip?: string; card?: boolean; hold?: number; opening?: boolean;
};
export type Look = {
  subs?: boolean; subsSize?: number; subsColor?: string; subsWords?: number; subsFont?: string; lufs?: number;
  accent?: string; opening?: boolean; frame?: boolean;
};
export type Film = {
  film: 1; kit?: string; brand?: string; unit?: string; title: string; about?: string; chapters?: string[]; look?: Look;
  spell?: Record<string, string>; highlight?: string[]; scenes: Scene[];
};

/** Ошибки описания: человеку, по строке на ошибку. */
export class FilmError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(problems.join("\n"));
    this.name = "FilmError";
    this.problems = problems;
  }
}

type Obj = Record<string, unknown>;
type Kind = "string" | "number" | "boolean" | "strings" | "numbers" | "tone" | "at" | "map" | "any";
type Spec = Record<string, Kind | `${Kind}!`>;
const isObj = (x: unknown): x is Obj => typeof x === "object" && x !== null && !Array.isArray(x);
const WORD: Record<Kind, string> = {
  string: "строка", number: "число", boolean: "true или false", strings: "список строк", numbers: "список чисел",
  tone: TONES.join(" | "), at: "слова диктора строкой", map: "объект «строка: строка»", any: "",
};
const fits = (kind: Kind, x: unknown): boolean => {
  if (kind === "any") return true;
  if (kind === "string") return typeof x === "string";
  if (kind === "at") return typeof x === "string" && x.trim() !== "";
  if (kind === "number") return typeof x === "number" && Number.isFinite(x);
  if (kind === "boolean") return typeof x === "boolean";
  if (kind === "strings") return Array.isArray(x) && x.every((y) => typeof y === "string");
  if (kind === "numbers") return Array.isArray(x) && x.every((y) => typeof y === "number");
  if (kind === "tone") return (TONES as readonly unknown[]).includes(x);
  return isObj(x) && Object.values(x).every((y) => typeof y === "string");
};

const FILM: Spec = { film: "any!", kit: "string", brand: "string", unit: "string", title: "string!", about: "string", chapters: "strings", look: "any", spell: "map", highlight: "strings", scenes: "any!" };
const LOOK: Spec = { subs: "boolean", subsSize: "number", subsColor: "string", subsWords: "number", subsFont: "string", lufs: "number", accent: "string", opening: "boolean", frame: "boolean" };
const SCENE: Spec = { id: "string!", chapter: "number", title: "string", background: "string", say: "strings", beats: "any", component: "string", cues: "map", clip: "string", card: "boolean", hold: "number", opening: "boolean" };
const ITEM: Record<string, Spec> = {
  title: { text: "string!", sub: "string", tone: "tone" },
  text: { text: "string!", size: "string", tone: "tone", mono: "boolean" },
  big: { text: "string!", label: "string", count: "boolean", strike: "at", tone: "tone" },
  cards: { cards: "any!" },
  rows: { rows: "any!" },
  list: { items: "any!", numbered: "boolean" },
  code: { text: "string!", lang: "string", file: "string", hot: "any" },
  plaque: { text: "string!", sub: "string", tone: "tone" },
  chips: { chips: "any!" },
  flow: { nodes: "any!" },
  image: { src: "string!", caption: "string" },
};
const LINE: Spec = { text: "string!", tone: "tone", at: "at" };
/** Части составной детали: поле → что лежит внутри и сколько помещается в кадр. */
const PARTS: Record<string, { field: string; spec: Spec; max: number }> = {
  cards: { field: "cards", spec: { title: "string!", value: "string", text: "string", tone: "tone", at: "at", mark: "string", markAt: "at" }, max: 4 },
  rows: { field: "rows", spec: { label: "string!", value: "string", note: "string", tone: "tone", at: "at" }, max: 8 },
  list: { field: "items", spec: LINE, max: 8 },
  chips: { field: "chips", spec: LINE, max: 8 },
  flow: { field: "nodes", spec: LINE, max: 6 },
  code: { field: "hot", spec: { lines: "numbers!", at: "at" }, max: 12 },
};
export const ITEM_TYPES = Object.keys(ITEM);
const COLOR = /^#[0-9a-f]{6}$/i;
/** Фоны движка; кроме них — `loop:<папка кадров>` и `image:<файл>` из media/ ролика. */
export const BACKGROUNDS = ["grid", "lanes", "plain"];
export const SUBS_COLORS: Record<string, string> = { yellow: "#ffd700", amber: "#ffb52e", green: "#3dffa2", cyan: "#7fe3ff", white: "#ffffff" };

/** Путь не выходит из папки ролика: описание приходит и по сети. */
const inside = (p: string) => p !== "" && !p.startsWith("/") && !p.includes("\\") && !p.split("/").some((x) => x === ".." || x === "");

/** Имя набора — имя папки, а не путь. */
export const KIT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;

type Say = (where: string, what: string) => void;
function shape(say: Say, where: string, x: unknown, spec: Spec): x is Obj {
  if (!isObj(x)) { say(where, "нужен объект"); return false; }
  for (const [k, v] of Object.entries(spec)) {
    const need = v.endsWith("!"), kind = (need ? v.slice(0, -1) : v) as Kind;
    if (x[k] === undefined) { if (need) say(where, `нет поля «${k}»`); }
    else if (!fits(kind, x[k])) say(where, `поле «${k}» — ${WORD[kind]}`);
  }
  for (const k of Object.keys(x)) if (!(k in spec)) say(where, `лишнее поле «${k}»; есть: ${Object.keys(spec).join(", ")}`);
  return true;
}
/** Вид ролика — в описании и в наборе один и тот же. Ошибки списком. */
export function parseLook(look: unknown): string[] {
  const bad: string[] = [], say: Say = (_, what) => bad.push(`look: ${what}`);
  if (!shape(say, "look", look, LOOK)) return bad;
  const range = (k: string, a: number, b: number) => { const n = look[k]; if (typeof n === "number" && (n < a || n > b)) say("look", `«${k}» — от ${a} до ${b}`); };
  range("subsSize", 50, 200); range("subsWords", 0, 10); range("lufs", -24, -9);
  if (typeof look.subsColor === "string" && !(look.subsColor in SUBS_COLORS) && !COLOR.test(look.subsColor)) say("look", `«subsColor» — ${Object.keys(SUBS_COLORS).join(", ")} или #rrggbb`);
  if (typeof look.accent === "string" && !COLOR.test(look.accent)) say("look", "«accent» — цвет #rrggbb");
  return bad;
}

export function parseFilm(raw: unknown): Film {
  const bad: string[] = [], say: Say = (where, what) => bad.push(where ? `${where}: ${what}` : what);
  if (!shape(say, "", raw, FILM)) throw new FilmError(bad);
  if (raw.film !== 1) say("", "поле «film» — версия описания, сейчас это 1");
  if (typeof raw.kit === "string" && !KIT_ID.test(raw.kit)) say("", "«kit» — имя набора: строчные латинские буквы, цифры и дефис");
  if (raw.look !== undefined) bad.push(...parseLook(raw.look));
  const chapters = Array.isArray(raw.chapters) ? raw.chapters.length : 0;
  const scenes = raw.scenes;
  if (!Array.isArray(scenes) || !scenes.length) { say("", "«scenes» — непустой список сцен"); throw new FilmError(bad); }

  const seen = new Set<string>();
  scenes.forEach((s: unknown, i) => {
    const where = `сцена ${isObj(s) && typeof s.id === "string" ? s.id : i + 1}`;
    if (!shape(say, where, s, SCENE)) return;
    if (typeof s.id === "string") {
      if (!/^[a-z0-9][a-z0-9-]*$/i.test(s.id)) say(where, "«id» — латиница, цифры и дефис: по нему называются файлы");
      if (seen.has(s.id)) say(where, "такой «id» уже есть");
      seen.add(s.id);
    }
    if (typeof s.chapter === "number" && (!Number.isInteger(s.chapter) || s.chapter < 0 || s.chapter > chapters)) say(where, `«chapter» — номер главы от 1 до ${chapters} (0 — вне глав)`);
    if (typeof s.background === "string" && !BACKGROUNDS.includes(s.background) && !/^(loop|image):[^/.][^\\]*$/.test(s.background)) say(where, `«background» — ${BACKGROUNDS.join(", ")}, loop:<папка> или image:<файл>`);
    if (typeof s.hold === "number" && (s.hold < 0 || s.hold > 30)) say(where, "«hold» — от 0 до 30");
    if (typeof s.clip === "string" && !inside(s.clip)) say(where, "«clip» — путь внутри media/ ролика");
    const kinds = ["beats", "component", "clip"].filter((k) => s[k] !== undefined);
    if (kinds.length > 1) say(where, `одно из двух: ${kinds.join(" или ")}`);
    if (!kinds.length && s.card !== true) say(where, "нечего показать: нужны «beats», «component», «clip» или «card»");
    if (s.card === true && !(typeof s.chapter === "number" && s.chapter > 0)) say(where, "перебивке нужен «chapter»: она показывает имя главы");
    if (s.cues !== undefined && s.component === undefined) say(where, "«cues» — только вместе с «component»");
    const spoken = Array.isArray(s.say) && s.say.some((x) => typeof x === "string" && x.trim());
    if (!spoken && !s.card && !s.clip && s.hold === undefined) say(where, "нет ни слов диктора («say»), ни «hold»: сцене неоткуда взять длину");
    if (s.beats === undefined) return;
    if (!Array.isArray(s.beats) || !s.beats.length) { say(where, "«beats» — непустой список ступеней"); return; }
    s.beats.forEach((b: unknown, j: number, all: unknown[]) => {
      const wb = `${where}, ступень ${j + 1}`;
      if (!shape(say, wb, b, { until: "at", items: "any!" })) return;
      if (b.until === undefined && j < all.length - 1) say(wb, "нет «until»: непонятно, на каких словах встаёт следующая ступень");
      if (b.until !== undefined && j === all.length - 1) say(wb, "у последней ступени «until» не нужен: она стоит до конца сцены");
      if (!Array.isArray(b.items) || !b.items.length) { say(wb, "«items» — непустой список деталей"); return; }
      b.items.forEach((it: unknown, k: number) => {
        const wi = `${wb}, деталь ${k + 1}`;
        if (!isObj(it) || typeof it.type !== "string" || !(it.type in ITEM)) { say(wi, `«type» — ${ITEM_TYPES.join(", ")}`); return; }
        const wt = `${wi} (${it.type})`;
        shape(say, wt, it, { type: "string!", at: "at", until: "at", ...ITEM[it.type] });
        if (it.type === "text" && it.size !== undefined && !["s", "m", "l"].includes(String(it.size))) say(wt, "«size» — s, m или l");
        if (it.type === "image" && typeof it.src === "string" && !inside(it.src)) say(wt, "«src» — путь внутри media/ ролика");
        const part = PARTS[it.type], list = part ? it[part.field] : undefined;
        if (!part || list === undefined) return;
        if (!Array.isArray(list) || !list.length) { say(wt, `«${part.field}» — непустой список`); return; }
        if (list.length > part.max) say(wt, `«${part.field}» — не больше ${part.max}: остальное в кадре не прочесть`);
        list.forEach((p: unknown, n: number) => {
          const wp = `${wt}, ${part.field} ${n + 1}`;
          if (!shape(say, wp, p, part.spec)) return;
          if (p.mark !== undefined && p.mark !== "ok" && p.mark !== "fail") say(wp, "«mark» — ok или fail");
        });
        if (it.type === "code" && typeof it.text === "string") {
          const n = it.text.split("\n").length;
          if (n > 18) say(wt, `в коде ${n} строк, в кадр помещается 18`);
          for (const h of list) if (isObj(h) && Array.isArray(h.lines) && h.lines.some((x) => typeof x !== "number" || x < 1 || x > n)) say(wt, `«hot» — номера строк от 1 до ${n}`);
        }
      });
    });
  });
  if (bad.length) throw new FilmError(bad);
  return raw as unknown as Film;
}
