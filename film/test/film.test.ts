// Описание, слова и шкала — без браузера и без ffmpeg.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FilmError, parseFilm, type Film } from "../src/film.ts";
import { plates, srt } from "../src/subs.ts";
import { buildTimeline, FPS, notes } from "../src/timeline.ts";
import { find, guess, timed, tokens } from "../src/words.ts";

const demo = () => JSON.parse(readFileSync(new URL("../examples/queue/film.json", import.meta.url), "utf8")) as Film;
const film = (over: object = {}, scene: object = {}): unknown => ({
  film: 1, title: "Проба", chapters: ["Одна"], scenes: [{ id: "a", chapter: 1, say: ["Раз два три.", "Раз четыре."], beats: [{ items: [{ type: "text", text: "т", at: "два" }] }], ...scene }], ...over,
});
const problems = (f: () => unknown): string[] => { try { f(); } catch (e) { if (e instanceof FilmError) return e.problems; throw e; } return []; };

test("пример из папки разбирается в обоих форматах и без замечаний", () => {
  for (const format of ["16x9", "9x16"] as const) assert.deepEqual(notes(buildTimeline(parseFilm(demo()), format).tl), []);
});
test("ошибки собираются списком и называют место", () => {
  const p = problems(() => parseFilm(film({ titel: "x" }, { beats: [{ items: [{ type: "текст" }, { type: "big", tone: "blue" }] }] })));
  assert.ok(p.some((x) => x.includes("лишнее поле «titel»")));
  assert.ok(p.some((x) => x.startsWith("сцена a, ступень 1, деталь 1: «type»")));
  assert.ok(p.some((x) => x.includes("деталь 2 (big): нет поля «text»")));
  assert.ok(p.some((x) => x.includes("поле «tone»")));
});
test("слов нет в сцене — ошибка, а не догадка", () => {
  const bad = (at: string) => problems(() => buildTimeline(parseFilm(film({}, { beats: [{ items: [{ type: "text", text: "т", at }] }] })), "16x9"));
  assert.match(bad("пять")[0]!, /слов «пять» диктор в этой сцене не говорит/);
  assert.match(bad("раз#3")[0]!, /звучит 2 раз, а нужно вхождение №3/);
  assert.deepEqual(bad("раз#2"), []);
});
test("деталь вне своей ступени — ошибка", () => {
  const p = problems(() => buildTimeline(parseFilm(film({}, { beats: [{ until: "раз#2", items: [{ type: "text", text: "т", at: "четыре" }] }, { items: [{ type: "text", text: "т" }] }] })), "16x9"));
  assert.match(p[0]!, /звучит вне этой ступени/);
});
test("путь наружу из папки ролика не проходит", () => {
  assert.ok(problems(() => parseFilm(film({}, { beats: [{ items: [{ type: "image", src: "../../etc/passwd" }] }] }))).length);
  assert.ok(problems(() => parseFilm(film({}, { beats: undefined, clip: "/etc/passwd" }))).length);
});
test("слова: подсветка, тире, вхождения, конец слов", () => {
  const t = tokens(["Это **важное слово** — тут.", "И ещё слово"]);
  assert.deepEqual(t.map((x) => x.w), ["Это", "важное", "слово", "тут.", "И", "ещё", "слово"]);
  assert.deepEqual(t.filter((x) => x.hl).map((x) => x.w), ["важное", "слово"]);
  assert.equal(t[2]!.dash, true);
  assert.deepEqual(find(t, "ещё слово>"), { index: 6, end: true });
  assert.deepEqual(find(t, "СЛОВО#2"), { index: 6, end: false });
});
test("новый голос двигает детали сам, чужая озвучка не принимается", () => {
  const f = parseFilm(film()), voice = (k: number) => ({ a: { dur: 3 * k, words: ["Раз", "два", "три.", "Раз", "четыре."].map((w, i) => ({ w, start: i * 0.5 * k, end: i * 0.5 * k + 0.4 * k })) } });
  const at = (k: number) => buildTimeline(f, "16x9", { voice: voice(k) }).tl.scenes[0]!.beats[0]!.items[0]!.at;
  assert.equal(at(1), 2); assert.equal(at(2), 2.5); // 1,5 с тишины в начале + место слова «два»
  const said = tokens(["Раз два"]);
  assert.match(problems(() => timed("a", said, [{ w: "раз", start: 0, end: 1 }, { w: "три", start: 1, end: 2 }]))[0]!, /слово 2: в тексте «два», в озвучке «три»/);
});
test("границы сцен — целые кадры, сцены стоят встык", () => {
  const { tl } = buildTimeline(parseFilm(demo()), "16x9");
  tl.scenes.forEach((s, i) => { assert.ok(Math.abs(s.start * FPS - Math.round(s.start * FPS)) < 1e-6); if (i) assert.equal(s.start, tl.scenes[i - 1]!.end); });
  assert.equal(tl.scenes.at(-1)!.end, tl.total);
});
test("плашка не рвёт предлог, число и хвост с «не»", () => {
  const cut = (text: string) => plates(guess(tokens([text])), "16x9").map((p) => p.words.map((w) => w.t).join(" "));
  for (const p of cut("Мы посчитали расходы на двести сорок два процента и записали это в журнал для проверки")) assert.doesNotMatch(p, /( |^)(на|и|в|для)$/);
  assert.ok(cut("Мы посчитали расходы на двести сорок два процента").some((p) => p.includes("двести сорок два")));
  const all = cut("Раз два три четыре пять шесть семь восемь").join(" ");
  assert.equal(all, "Раз два три четыре пять шесть семь восемь"); // ни одно слово не потерялось
});
test("плашки не перекрываются, srt идёт по порядку", () => {
  const { tl, words } = buildTimeline(parseFilm(demo()), "9x16");
  tl.subs.forEach((p, i) => { assert.ok(p.to > p.from); if (i) assert.ok(p.from >= tl.subs[i - 1]!.to - 1e-6); });
  const text = srt(words), blocks = text.trim().split("\n\n");
  assert.match(blocks[0]!, /^1\n00:00:01,500 --> /);
  for (const b of blocks) assert.ok(b.split("\n").length <= 4, b);
});
test("длинная шкала доходит через трубу целиком, даже если её читают не спеша", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "film-"));
  try {
    const long = film({ scenes: Array.from({ length: 300 }, (_, i) => ({ id: `s${i}`, chapter: 1, say: ["Раз два три.", "Раз четыре."], beats: [{ items: [{ type: "text", text: "т", at: "два" }] }] })) });
    writeFileSync(path.join(dir, "film.json"), JSON.stringify(long));
    const cli = new URL("../src/cli.ts", import.meta.url).pathname;
    const out = execFileSync("sh", ["-c", '"$0" "$1" check --film "$2" --timeline | (sleep 1; cat)', process.execPath, cli, path.join(dir, "film.json")], { encoding: "utf8", maxBuffer: 1 << 26 });
    assert.ok(out.length > 200_000, `вывод короче, чем нужно тесту: ${out.length}`);
    assert.equal(JSON.parse(out).scenes.length, 300);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
