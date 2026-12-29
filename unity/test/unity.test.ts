// Движок на подделке редактора: описание, поиск проекта, запуск, проверка кадров, сборка mp4. Настоящий Unity — в editor.test.ts.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { scrub } from "../src/editor.ts";
import { lookOf, parseScene, SceneError, valuesFile } from "../src/scene.ts";

const cli = path.resolve(import.meta.dirname, "../src/cli.ts"), dir = mkdtempSync(path.join(os.tmpdir(), "sepia-unity-"));
process.on("exit", () => rmSync(dir, { recursive: true, force: true }));
const env = { ...process.env, UNITY_EDITOR: path.join(import.meta.dirname, "fake-editor.ts"), UNITY_PROJECTS: path.join(dir, "projects"), DISPLAY: ":0", UNITY_SCREEN: "" };
const run = (args: string[], over: Record<string, string> = {}) => spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", env: { ...env, ...over } });
const noTools = ["ffmpeg", "ffprobe"].some((x) => spawnSync(x, ["-version"]).status !== 0) && "нет ffmpeg";
let n = 0;
/** Как зовёт очередь: описание строкой в job.json, рядом пустая out/. */
function shoot(scene: object, params: object = { quality: "draft" }, over: Record<string, string> = {}) {
  const at = path.join(dir, `job-${++n}`), out = path.join(at, "out");
  mkdirSync(out, { recursive: true });
  writeFileSync(path.join(at, "job.json"), JSON.stringify({ params: { scene: JSON.stringify({ unity: 1, ...scene }), ...params } }));
  return { ...run(["render", "--job", path.join(at, "job.json"), "--out", out], over), out };
}
const problems = (raw: unknown): string => { try { parseScene(raw); return ""; } catch (e) { assert.ok(e instanceof SceneError); return e.problems.join("\n"); } };

test("описание: проект и сцена — именем, кадры — подряд, значения — числа и строки", () => {
  assert.deepEqual(parseScene({ unity: 1, shot: "Cube" }), { project: "base", shot: "Cube", values: {} });
  assert.deepEqual(parseScene({ unity: 1, project: "my-game", shot: "Cube", frames: "10-19", values: { drop: 2, color: "#fff" } }), { project: "my-game", shot: "Cube", frames: [10, 19], values: { drop: 2, color: "#fff" } });
  for (const [raw, say] of [
    [[], /JSON-объект/], [{ shot: "Cube" }, /"unity": 1/], [{ unity: 1 }, /«shot»/], [{ unity: 1, shot: "Cube", project: "../../etc" }, /«project»/], [{ unity: 1, shot: "Cube", project: "/srv/x" }, /«project»/],
    [{ unity: 1, shot: "-executeMethod" }, /«shot»/], [{ unity: 1, shot: "Cube", frames: "9-3" }, /«frames»/], [{ unity: 1, shot: "Cube", frames: "0-9000" }, /не больше 7200/],
    [{ unity: 1, shot: "Cube", values: { a: "x\ny=1" } }, /values\.a/], [{ unity: 1, shot: "Cube", values: { "a=b": 1 } }, /values: имя/], [{ unity: 1, shot: "Cube", values: { a: { b: 1 } } }, /values\.a/], [{ unity: 1, shot: "Cube", argv: "x" }, /лишнее поле «argv»/],
  ] as const) assert.match(problems(raw), say);
  assert.match(problems({ unity: 2, shot: 1, frames: 5 }), /unity[^]*shot[^]*frames/, "ошибки — все сразу");
});

test("размер кадра — из формата и качества; значения — строками «имя=значение»", () => {
  assert.deepEqual([lookOf("16x9", "final"), lookOf("9x16", "draft")].map((l) => [l.width, l.height, l.sub]), [[1920, 1080, 8], [540, 960, 1]]);
  assert.equal(valuesFile({ drop: 1.5, color: "#8a93a0" }), "drop=1.5\ncolor=#8a93a0\n");
});

test("журнал: строк об учётной записи и почты в нём нет", () => {
  assert.equal(scrub("Licensed to someone"), null);
  assert.equal(scrub("письмо на a.b@example.com ушло"), "письмо на <почта> ушло");
  assert.equal(scrub("SEPIA кадров 30 из 60"), "SEPIA кадров 30 из 60");
  assert.equal(scrub(`${os.homedir()}/x.cs [IP] 192.168.1.7`), "~/x.cs [IP] <адрес>");
  for (const x of ["a.cs(1,2): error CS1519: Invalid token '}'", "a.cs(1,2): error CS0246: 'SerializeField' could not be found"]) assert.equal(scrub(x), x);
});

test("неверный вызов — 2, ошибка описания — 1, редактор не настроен — 5", () => {
  assert.equal(run([]).status, 2);
  assert.equal(run(["render", "--scene", "a.json", "--job", "b.json"]).status, 2);
  const none = shoot({ project: "нет", shot: "Cube" });
  assert.equal(none.status, 1);
  const missing = shoot({ project: "missing", shot: "Cube" });
  assert.equal(missing.status, 1); assert.match(missing.stderr, /проекта «missing» на этом ПК нет; есть: base/);
  assert.equal(run(["check", "--scene", path.resolve(import.meta.dirname, "../examples/cube/scene.json")]).status, 0, "пример из репозитория годится");
  const bare = shoot({ shot: "Cube" }, {}, { UNITY_EDITOR: "" });
  assert.equal(bare.status, 5); assert.match(bare.stderr, /не задан UNITY_EDITOR/);
  assert.equal(shoot({ shot: "Cube" }, {}, { UNITY_EDITOR: "/нет/Unity" }).status, 5);
});

test("свой проект виден по имени: папка с Assets/Sepia внутри", () => {
  mkdirSync(path.join(dir, "projects/own/Assets/Sepia"), { recursive: true });
  mkdirSync(path.join(dir, "projects/other/Assets"), { recursive: true });
  writeFileSync(path.join(dir, "projects/own/Assets/Sepia/Shot.cs"), "");
  assert.deepEqual(run(["list"]).stdout.trim().split("\n"), ["base", "own"]);
});

test("съёмка: кадры стали mp4, рядом лист и отчёт; редактору ушли имена и файл значений, а не текст описания", { skip: noTools }, () => {
  const r = shoot({ shot: "Cube", frames: "5-19", values: { drop: 2 } }, { quality: "draft", format: "9x16" });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(readdirSync(r.out).sort(), ["report.json", "seen.json", "sheet.jpg", "unity.log", "values.txt", "video.mp4"]);
  const probe = spawnSync("ffprobe", ["-v", "error", "-count_packets", "-show_entries", "stream=codec_type,width,height,r_frame_rate,nb_read_packets", "-of", "csv=p=0", path.join(r.out, "video.mp4")], { encoding: "utf8" }).stdout.trim();
  assert.equal(probe, "video,540,960,30/1,15");
  const seen = JSON.parse(readFileSync(path.join(r.out, "seen.json"), "utf8")) as { args: string[]; values: string };
  assert.equal(seen.values, "drop=2\n");
  assert.deepEqual(seen.args.slice(seen.args.indexOf("-shot"), seen.args.indexOf("-shot") + 2), ["-shot", "Cube"]);
  assert.ok(seen.args.includes("-batchmode") && seen.args.includes("5-19"));
  const log = readFileSync(path.join(r.out, "unity.log"), "utf8");
  assert.doesNotMatch(log, /@|Licensed/); assert.match(log, /<почта>/);
  assert.match(r.stdout, /кадров 15\n[^]*готово: кадров 15, 540x960, 0\.5 с/);
});

test("плохие кадры — код 4 и ролика нет: пустой, розовая заглушка, дыра", { skip: noTools }, () => {
  for (const [shot, say] of [["Flat", /кадр 0: пустой[^]*кадров с ошибкой: 15/], ["Pink", /кадр 0: розовая заглушка/], ["Hole", /^кадра 3 нет/]] as const) {
    const r = shoot({ shot });
    assert.equal(r.status, 4, shot); assert.match(r.stderr, say);
    assert.equal(existsSync(path.join(r.out, "video.mp4")), false);
    assert.ok(existsSync(path.join(r.out, "frames")), "кадры остаются — посмотреть, что не так");
  }
});

test("сбой редактора назван словами: сцены нет, код не собрался, лицензии нет", () => {
  for (const [shot, say] of [["Nope", /^сцены «Nope» нет; есть: Cube$/m], ["Broken", /error CS1002/], ["License", /нет лицензии Unity/]] as const) {
    const r = shoot({ shot });
    assert.equal(r.status, 3, shot); assert.match(r.stderr, say);
  }
});
