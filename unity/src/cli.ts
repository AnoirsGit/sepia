// Программа движка: check — разобрать описание, render — снять кадры и собрать mp4, setup — подготовить проект. Коды выхода — в CONTRACT.md.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { EditorError, runEditor } from "./editor.ts";
import { checkFrames, FramesError, pack } from "./frames.ts";
import { findEditor, findProject, listProjects, SetupError } from "./project.ts";
import { lookOf, parseScene, SceneError, valuesFile, type Format, type Quality, type Scene } from "./scene.ts";

const USAGE = `unity check  --scene scene.json
unity render --scene scene.json --out папка [--format 16x9|9x16] [--draft] [--keep]
unity render --job job.json --out папка
unity setup  --project имя
unity list`;
class Usage extends Error {}

const json = (file: string): unknown => {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { throw new Usage(`не прочитать файл: ${file}`); }
  try { return JSON.parse(text); } catch (e) { throw new SceneError([`${path.basename(file)}: это не JSON — ${(e as Error).message}`]); }
};
const formatOf = (x: unknown): Format => { if (x === undefined || x === "16x9") return "16x9"; if (x === "9x16") return x; throw new Usage(`формат — 16x9 или 9x16, а не «${String(x)}»`); };

/** Задание очереди: описание лежит строкой в `params.scene`, рядом — формат и качество. */
function fromJob(file: string): { scene: Scene; format: Format; quality: Quality } {
  const p = (json(file) as { params?: Record<string, unknown> }).params ?? {};
  if (typeof p.scene !== "string") throw new Usage("в job.json нет params.scene");
  let raw: unknown;
  try { raw = JSON.parse(p.scene); } catch (e) { throw new SceneError([`описание съёмки — не JSON: ${(e as Error).message}`]); }
  if (p.quality !== undefined && p.quality !== "draft" && p.quality !== "final") throw new Usage(`качество — draft или final, а не «${String(p.quality)}»`);
  return { scene: parseScene(raw), format: formatOf(p.format), quality: p.quality ?? "final" };
}

async function render(o: { scene: Scene; format: Format; quality: Quality }, out: string, keep: boolean): Promise<number> {
  const { scene } = o, look = lookOf(o.format, o.quality), project = findProject(scene.project), editor = findEditor(), t0 = Date.now();
  const frames = path.join(out, "frames"), values = path.join(out, "values.txt"), say = (x: string) => console.log(x);
  rmSync(frames, { recursive: true, force: true });      // кадры прошлой пробы в той же папке попали бы в этот ролик
  mkdirSync(frames, { recursive: true });
  writeFileSync(values, valuesFile(scene.values));
  if (!existsSync(path.join(project, "Library"))) say("первый запуск проекта: Unity собирает кэш, это несколько минут");
  await runEditor(editor, project, "Sepia.EditorTools.CaptureCli.Run", ["-out", frames, "-shot", scene.shot, "-size", `${look.width}x${look.height}`, "-ss", String(look.ss),
    "-msaa", String(look.msaa), "-sub", String(look.sub), "-values", values, ...(scene.frames ? ["-frames", scene.frames.join("-")] : [])], path.join(out, "unity.log"), say)
    .catch((e: unknown) => { throw e instanceof EditorError ? new EditorError(reason(frames) ?? e.message) : e; });
  const shot = report(frames);
  if (shot?.status !== "ok") throw new EditorError(shot?.message || "редактор вышел без отчёта съёмки");
  const { problems, notes } = await checkFrames(frames, shot.first, shot.last, look);
  for (const x of notes) say(`замечание — ${x}`);
  writeFileSync(path.join(out, "report.json"), JSON.stringify({ scene, format: o.format, quality: o.quality, look, shot, problems, notes, seconds: Math.round((Date.now() - t0) / 100) / 10 }, null, 1));
  if (problems.length) { console.error([...problems.slice(0, 8), `кадров с ошибкой: ${problems.length}`].join("\n")); return 4; }
  await pack(frames, shot.first, shot.last, shot.fps, look, out);
  if (!keep) rmSync(frames, { recursive: true });
  say(`готово: кадров ${shot.last - shot.first + 1}, ${look.width}x${look.height}, ${((shot.last - shot.first + 1) / shot.fps).toFixed(1)} с ролика за ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  return 0;
}

type Report = { status: string; message: string; fps: number; first: number; last: number };
function report(frames: string): Report | null { try { return JSON.parse(readFileSync(path.join(frames, "capture.json"), "utf8")) as Report; } catch { return null; } }
/** Что сказала сама съёмка: «сцены Kube нет; есть: Cube» полезнее кода выхода редактора. */
const reason = (frames: string): string | null => { const r = report(frames); return r && r.status !== "ok" && r.message ? r.message : null; };

async function setup(id: string): Promise<number> {
  const project = findProject(id), log = path.join(project, "Logs", "sepia-setup.log");
  mkdirSync(path.dirname(log), { recursive: true });
  // Два захода: первый ставит пакеты и собирает код, второй применяет настройки уже собранным кодом.
  for (const _ of [1, 2]) await runEditor(findEditor(), project, "Sepia.EditorTools.ProjectSetup.Apply", [], log, (x) => console.log(x));
  return 0;
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: {
      scene: { type: "string" }, job: { type: "string" }, out: { type: "string" }, format: { type: "string" }, project: { type: "string" },
      draft: { type: "boolean", default: false }, keep: { type: "boolean", default: false }, help: { type: "boolean", default: false },
    } });
  } catch (e) { throw new Usage((e as Error).message); }
  const { values: v, positionals: [command, ...rest] } = parsed;
  if (v.help) { console.log(USAGE); return 0; }
  if (rest.length) throw new Usage("лишние слова в команде");
  if (command === "list") { console.log(listProjects().join("\n")); return 0; }
  if (command === "setup") { if (!v.project) throw new Usage("нужно --project имя"); return setup(v.project); }
  if (command !== "check" && command !== "render") throw new Usage("команда — check, render, setup или list");
  if (!!v.scene === !!v.job) throw new Usage("нужно одно из двух: --scene или --job");
  const o = v.job ? fromJob(v.job) : { scene: parseScene(json(v.scene!)), format: formatOf(v.format), quality: v.draft ? "draft" as const : "final" as const };
  if (command === "check") { findProject(o.scene.project); console.log(`годится: ${o.scene.project} / ${o.scene.shot}`); return 0; }
  if (!v.out) throw new Usage("нужна папка --out");
  try { os.setPriority(10); } catch { /* не дали — снимаем с обычным приоритетом */ }
  return render(o, path.resolve(v.out), v.keep);
}

main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e: unknown) => {
  if (e instanceof SceneError) { console.error([...e.problems, `ошибок в описании: ${e.problems.length}`].join("\n")); process.exitCode = 1; }
  else if (e instanceof Usage) { console.error(`${e.message}\n${USAGE}`); process.exitCode = 2; }
  else if (e instanceof SetupError) { console.error(e.message); process.exitCode = 5; }
  else if (e instanceof EditorError || e instanceof FramesError) { console.error(e.message); process.exitCode = 3; }
  else { console.error(e); process.exitCode = 3; }
});
