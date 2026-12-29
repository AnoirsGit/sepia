// Набор: чужой голос, свои кадры и вид — по имени. Программа голоса здесь подставная: пишет слова по порядку и гудок вместо речи.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { FilmError, parseFilm } from "../src/film.ts";
import { dress, loadKit } from "../src/kit.ts";
import { findChrome } from "../src/render.ts";

const cli = path.resolve(import.meta.dirname, "../src/cli.ts"), root = mkdtempSync(path.join(os.homedir(), ".cache/film-kit-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
process.env.FILM_KITS = path.join(root, "kits");
const run = (...a: string[]) => spawnSync(process.execPath, [cli, ...a], { encoding: "utf8" });
const has = (cmd: string) => spawnSync(cmd, ["-version"]).status === 0;
const live = has("ffmpeg") && findChrome() !== null;
const kit = (id: string, json: object, files: Record<string, string> = {}) => {
  const dir = path.join(root, "kits", id); mkdirSync(path.join(dir, "scenes"), { recursive: true });
  writeFileSync(path.join(dir, "kit.json"), JSON.stringify({ kit: 1, title: id, ...json }));
  for (const [name, text] of Object.entries(files)) { writeFileSync(path.join(dir, name), text); if (name.endsWith(".sh")) chmodSync(path.join(dir, name), 0o755); }
  return dir;
};
const film = (over: object = {}) => ({ film: 1, title: "Проба", scenes: [
  { id: "a", say: ["Раз, два, **три**."], beats: [{ items: [{ type: "big", text: "3", at: "три" }] }] },
  { id: "b", say: ["Юзедж готов."], beats: [{ items: [{ type: "text", text: "да", at: "готов" }] }] },
], ...over });
const save = (name: string, json: unknown) => { const f = path.join(root, name); writeFileSync(f, JSON.stringify(json)); return f; };
const problems = (f: () => unknown): string[] => { try { f(); } catch (e) { if (e instanceof FilmError) return e.problems; throw e; } return []; };

// слово — полсекунды; громкость ходит, чтобы проверке места голоса было за что зацепиться
const VOICE = `#!/usr/bin/env node
const fs = require("node:fs"), { execFileSync } = require("node:child_process"), [, , input, out] = process.argv;
const words = {};
fs.appendFileSync(__dirname + "/calls", "x");
for (const s of JSON.parse(fs.readFileSync(input, "utf8")).scenes) {
  const w = s.say.join(" ").split(/\\s+/);
  words[s.id] = w.map((x, i) => ({ w: x, start: 0.1 + i * 0.5, end: 0.5 + i * 0.5 }));
  execFileSync("ffmpeg", ["-v", "error", "-y", "-f", "lavfi", "-i", "sine=f=300:d=" + (w.length * 0.5 + 0.2) + ":r=48000,volume='0.2+0.8*abs(sin(t*5))':eval=frame", "-ac", "1", out + "/" + s.id + ".wav"]);
}
fs.writeFileSync(out + "/words.json", JSON.stringify(words));
`;

test("имя набора — не путь, а чего нет — сказано с перечнем", () => {
  for (const id of ["../kits/x", "/etc", "a/b", "..", "Верх", ""]) assert.match(problems(() => parseFilm(film({ kit: id })))[0]!, /«kit» — имя набора/, id);
  kit("own", {});
  const p = problems(() => loadKit("nope"));
  assert.match(p[0]!, /набора «nope» на этом ПК нет; есть: .*own.*queue/);
});
test("ошибки в kit.json названы, голос без {in} и {out} не принят", () => {
  kit("broken", { looks: {}, look: { subsSize: 900 }, voice: { argv: ["./voice.sh"] } });
  const p = problems(() => loadKit("broken")).join("\n");
  assert.match(p, /лишнее поле «looks»/); assert.match(p, /subsSize» — от 50 до 200/); assert.match(p, /"\{in\}" и "\{out\}"/);
});
test("описание сильнее набора", () => {
  kit("look", { brand: "набор", look: { subsSize: 120, subsColor: "cyan" }, spell: { докер: "Docker" }, highlight: ["раз"] });
  const f = dress(parseFilm(film({ look: { subsColor: "green" }, highlight: ["два"] })), loadKit("look"));
  assert.deepEqual(f.look, { subsSize: 120, subsColor: "green" });
  assert.equal(f.brand, "набор"); assert.deepEqual(f.spell, { докер: "Docker" }); assert.deepEqual(f.highlight, ["раз", "два"]);
});
test("набор и --project вместе — неверный вызов; проверка описания голос не зовёт", () => {
  const dir = kit("mute", { voice: { argv: ["./voice.sh", "{in}", "{out}"] } }, { "voice.sh": VOICE }), f = save("mute.json", film({ kit: "mute" }));
  assert.equal(run("check", "--film", f, "--project", root).status, 2);
  const r = run("check", "--film", f);
  assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /озвучит набор mute/); assert.ok(!existsSync(path.join(dir, "calls")));
});
test("голос упал — код 5, его последние слова и чистая папка", () => {
  kit("bad", { voice: { argv: ["./voice.sh", "{in}", "{out}"] } }, { "voice.sh": "#!/bin/sh\necho 'модель не найдена' >&2\nexit 7\n" });
  kit("gone", { voice: { argv: ["./нет.sh", "{in}", "{out}"] } });
  kit("empty", { voice: { argv: ["true", "{in}", "{out}"] } });
  for (const [id, say] of [["bad", /кодом 7: модель не найдена/], ["gone", /не запустился/], ["empty", /не оставила words\.json/]] as const) {
    const out = path.join(root, `out-${id}`), r = run("render", "--film", save(`${id}.json`, film({ kit: id })), "--out", out);
    assert.equal(r.status, 5, r.stderr); assert.match(r.stderr, say); assert.doesNotMatch(r.stderr, /\n\s+at /);
    assert.ok(!existsSync(path.join(out, ".film")));
  }
});
test("пример с набором из репозитория годится в обоих форматах", () => {
  const f = path.resolve(import.meta.dirname, "../examples/kit/film.json");
  for (const format of ["16x9", "9x16"]) { const r = run("check", "--film", f, "--format", format); assert.equal(r.status, 0, r.stderr); assert.doesNotMatch(r.stdout, /замечание/); }
});
test("задание из очереди: голос, кадр и вид — из набора", { skip: live ? false : "нет ffmpeg или браузера Remotion", timeout: 240000 }, () => {
  const dir = kit("full", { look: { subsSize: 120 }, spell: { докер: "Docker" }, voice: { argv: ["./voice.sh", "{in}", "{out}"] } }, {
    "voice.sh": VOICE,
    "scenes/index.tsx": `import { Backdrop, T, useS } from "@film/kit";\nconst Own = () => { const { on } = useS(); return <><Backdrop name="plain" /><T s={200} o={on("done")}>свой кадр</T></>; };\nexport const scenes = { Own };\n`,
  });
  const f = film({ kit: "full" }); f.scenes[1] = { id: "b", say: ["Юзедж готов."], component: "Own", cues: { done: "готов" } } as never;
  const out = path.join(root, "out-full"), r = run("render", "--job", save("job.json", { params: { film: JSON.stringify(f), format: "9x16", quality: "draft" } }), "--out", out);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const report = JSON.parse(readFileSync(path.join(out, "report.json"), "utf8")) as { ok: boolean; voice: boolean; checks: { name: string; ok: boolean }[] };
  assert.equal(report.ok, true); assert.equal(report.voice, true);
  assert.ok(report.checks.some((c) => c.name === "голос на своём месте" && c.ok));
  assert.match(readFileSync(path.join(out, "video.srt"), "utf8"), /Docker/i);
  assert.equal(readFileSync(path.join(dir, "calls"), "utf8"), "x"); assert.ok(!existsSync(path.join(out, ".film")));
});
