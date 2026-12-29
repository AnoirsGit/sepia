// Живая сборка: описание → mp4 и проверка файла. Нужны ffmpeg и браузер Remotion; нет их — тест пропускается вслух.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { shift } from "../src/check.ts";
import { findChrome } from "../src/render.ts";

const cli = path.resolve(import.meta.dirname, "../src/cli.ts");
const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { encoding: "utf8" });
const has = (cmd: string) => spawnSync(cmd, ["-version"]).status === 0;
const live = has("ffmpeg") && findChrome() !== null;
const dir = mkdtempSync(path.join(os.homedir(), ".cache/film-test-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const film = { film: 1, title: "Проба", brand: "тест", chapters: ["Одна", "Две"], scenes: [
  { id: "a", chapter: 1, title: "Счёт", say: ["Раз, два, **три**."], beats: [{ items: [{ type: "big", text: "3", at: "три" }] }] },
  { id: "b", chapter: 2, say: ["Готово."], component: "Own", cues: { done: "готово" } },
] };

test("коды выхода: ошибка описания — 1, неверный вызов — 2", () => {
  const f = path.join(dir, "bad.json");
  writeFileSync(f, JSON.stringify({ film: 1, title: "x", scenes: [{ id: "a", say: ["Раз."], beats: [{ items: [{ type: "text", text: "т", at: "два" }] }] }] }));
  const bad = run("check", "--film", f);
  assert.equal(bad.status, 1); assert.match(bad.stderr, /сцена a, ступень 1/);
  assert.equal(run("render", "--film", f, "--out", dir).status, 1);
  assert.equal(run("render", "--film", f).status, 2);
  assert.equal(run("check").status, 2);
  assert.equal(run("render", "--job", f, "--project", dir, "--out", dir).status, 2);
});
test("свои кадры без папки ролика не собираются", () => {
  const f = path.join(dir, "own.json");
  writeFileSync(f, JSON.stringify(film));
  const r = run("check", "--film", f);
  assert.equal(r.status, 1); assert.match(r.stderr, /нужен --project/);
});
test("сдвиг дорожки виден", () => {
  const part = Float64Array.from({ length: 400 }, (_, i) => Math.abs(Math.sin(i / 7) * Math.sin(i / 31)) * 1000), all = new Float64Array(1200);
  all.set(part, 210);
  assert.equal(shift(all, part, 1), 50); // 10 шагов по 5 мс
});
test("ролик с голосом и своим кадром собирается и проходит проверку", { skip: live ? false : "нет ffmpeg или браузера Remotion", timeout: 240000 }, () => {
  const p = path.join(dir, "ролик с пробелом"), f = path.join(p, "film.json"), out = path.join(dir, "out"), work = path.join(dir, "work");
  mkdirSync(path.join(p, "audio"), { recursive: true }); mkdirSync(path.join(p, "scenes"));
  writeFileSync(f, JSON.stringify(film));
  writeFileSync(path.join(p, "scenes/index.tsx"), `import React from "react";
import { Backdrop, Panel, T, area, useS } from "@film/kit";
const Own: React.FC = () => { const { on, v } = useS(); return <><Backdrop name="plain" /><Panel r={area(v)}><T s={90} o={on("done")}>свой кадр</T></Panel></>; };
export const scenes = { Own };
`);
  // вместо речи — гудки разной высоты: проверке важны место и громкость, а не слова
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=300:d=4:r=48000,volume='0.2+0.8*abs(sin(t*5))':eval=frame", "-ac", "1", path.join(p, "audio/voice.wav")]);
  writeFileSync(path.join(p, "audio/words.json"), JSON.stringify([["Раз,", 0.2, 0.6, "a"], ["два,", 0.8, 1.2, "a"], ["три.", 1.4, 1.9, "a"], ["Готово.", 2.6, 3.4, "b"]].map(([w, start, end, scene]) => ({ w, start, end, scene }))));
  const go = () => run("render", "--film", f, "--project", p, "--out", out, "--draft", "--work", work);
  const r = go();
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(readFileSync(path.join(out, "report.json"), "utf8")) as { ok: boolean; voice: boolean; width: number; checks: { name: string; ok: boolean }[] };
  assert.equal(report.ok, true); assert.equal(report.voice, true); assert.equal(report.width, 960);
  assert.ok(report.checks.some((c) => c.name === "голос на своём месте" && c.ok));
  for (const x of ["video.mp4", "video.srt", "sheet.jpg"]) assert.ok(existsSync(path.join(out, x)), x);
  // второй раз без правок — кадры берутся готовыми
  const again = go();
  assert.equal(again.status, 0, again.stderr); assert.match(again.stdout, /готовых кусков 2/); assert.doesNotMatch(again.stdout, /кадры \d/);
});
test("клип без звука — не ошибка: ролик без голоса с ним проходит приёмку", { skip: live ? false : "нет ffmpeg или браузера Remotion", timeout: 240000 }, () => {
  const p = path.join(dir, "немой клип"), f = path.join(p, "film.json"), out = path.join(dir, "out-mute");
  mkdirSync(path.join(p, "media"), { recursive: true });
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=960x540:r=30:d=1", "-pix_fmt", "yuv420p", path.join(p, "media/mute.mp4")]);
  writeFileSync(f, JSON.stringify({ film: 1, title: "Проба", look: { opening: false }, scenes: [{ id: "c", clip: "mute.mp4" }, film.scenes[0]], chapters: film.chapters }));
  const r = run("render", "--film", f, "--project", p, "--out", out, "--draft");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(readFileSync(path.join(out, "report.json"), "utf8")) as { ok: boolean; lufs: number | null; checks: { name: string }[] };
  assert.equal(report.ok, true); assert.equal(report.lufs, null);
  assert.ok(!report.checks.some((c) => c.name === "громкость"));
});
