// Рендер: каждая сцена — свой кусок без звука, потом склейка без пересжатия и звук. Рядом с куском лежит отпечаток
// шкалы и кода: ничего не поменялось — кусок берётся готовым, поменялся голос или кадр — рисуется заново.
import { createHash } from "node:crypto";
import { existsSync, linkSync, copyFileSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync, cpSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect, type Report } from "./check.ts";
import { ffmpeg } from "./ffmpeg.ts";
import type { Film } from "./film.ts";
import type { Project } from "./project.ts";
import { makeSound } from "./sound.ts";
import { srt } from "./subs.ts";
import { buildTimeline, type Format, type Timeline } from "./timeline.ts";

const here = path.dirname(fileURLToPath(import.meta.url)), root = path.resolve(here, "..");
export type RenderOptions = { out: string; format: Format; draft: boolean; work?: string; log?: (line: string) => void; signal?: AbortSignal };

/** Папка с файлами → отпечаток: код — по содержимому, крупные медиа — по размеру и времени правки. */
const print = (dir: string, byContent: boolean): string => {
  if (!existsSync(dir)) return "";
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((x) => x.isFile()).map((x) => path.join(x.parentPath, x.name)).sort()
    .map((f) => f + (byContent ? readFileSync(f, "utf8") : "")).join("\n");
};
const linkTree = (from: string, to: string) => {
  mkdirSync(to, { recursive: true });
  for (const x of readdirSync(from)) {
    const a = realpathSync(path.join(from, x)), b = path.join(to, x);
    if (existsSync(b)) continue;
    if (statDir(a)) linkTree(a, b);
    else try { linkSync(a, b); } catch { copyFileSync(a, b); }
  }
};
const statDir = (p: string) => { try { readdirSync(p); return true; } catch { return false; } };
/** Браузер Remotion: свой (FILM_CHROME), уже скачанный рядом с зависимостями или — null — Remotion скачает сам. */
export function findChrome(): string | null {
  if (process.env.FILM_CHROME) return process.env.FILM_CHROME;
  for (let d = root; ; d = path.dirname(d)) {
    const base = path.join(d, "node_modules/.remotion/chrome-headless-shell");
    if (existsSync(base)) for (const v of readdirSync(base).sort().reverse()) for (const sys of ["linux64", "linux-arm64", "mac-arm64", "mac-x64"]) {
      const f = path.join(base, v, sys, `chrome-headless-shell-${sys}`, "chrome-headless-shell");
      if (existsSync(f)) return f;
    }
    if (d === path.dirname(d)) return null;
  }
}

async function makeBundle(work: string, project: Project): Promise<string> {
  const { bundle } = await import("@remotion/bundler");
  const pub = path.join(work, "public"), outDir = path.join(work, "bundle");
  rmSync(pub, { recursive: true, force: true }); rmSync(outDir, { recursive: true, force: true });
  cpSync(path.join(root, "assets/fonts"), path.join(pub, "fonts"), { recursive: true });
  const modules = [path.join(root, "node_modules"), path.resolve(root, "../node_modules")].filter((p) => existsSync(p));
  const url = await bundle({
    entryPoint: path.join(here, "rm/entry.tsx"), publicDir: pub, outDir, enableCaching: false,
    webpackOverride: (c) => ({
      ...c,
      resolve: { ...c.resolve, modules: ["node_modules", ...modules], alias: {
        ...(c.resolve?.alias as Record<string, string> | undefined),
        "@film/kit": path.join(here, "rm/kit.ts"),
        "@film/scenes": project.code ? path.join(realpathSync(project.dir!), "scenes/index.tsx") : path.join(here, "rm/none.ts"),
      } },
    }),
  });
  // медиа — ссылками, а не копией: петли фона весят сотни мегабайт
  if (project.dir && existsSync(path.join(project.dir, "media"))) linkTree(path.join(project.dir, "media"), path.join(outDir, "public/media"));
  return url;
}

export async function render(film: Film, project: Project, o: RenderOptions): Promise<Report> {
  const log = o.log ?? (() => {}), work = o.work ?? path.join(o.out, ".film"), keep = o.work !== undefined;
  const { tl, words } = buildTimeline(film, o.format, project);
  mkdirSync(o.out, { recursive: true });
  const parts = path.join(work, `${o.format}${o.draft ? "-draft" : ""}`), tmp = path.join(work, `tmp-${process.pid}`);
  mkdirSync(parts, { recursive: true }); mkdirSync(tmp, { recursive: true });
  const before = process.env.TMPDIR;
  process.env.TMPDIR = tmp; // кадры Remotion — на диск рядом с роликом, а не в память
  try {
    writeFileSync(path.join(work, "timeline.json"), JSON.stringify(tl, null, 1));
    const code = print(path.join(here, "rm"), true) + (project.code ? print(path.join(project.dir!, "scenes"), true) : "") + (project.dir ? print(path.join(project.dir, "media"), false) : "");
    // рамке нужна вся шкала (полоса глав), поэтому в отпечатке — времена всех сцен
    const common = JSON.stringify({ ...tl, scenes: tl.scenes.map((s) => [s.id, s.chapter, s.start, s.end]), subs: [] }) + code;
    const jobs = tl.scenes.map((s, i) => {
      const a = Math.round(s.start * tl.fps), b = Math.round(s.end * tl.fps) - 1, subs = tl.subs.filter((p) => p.to > s.start && p.from < s.end);
      return { id: s.id, file: path.join(parts, `${String(i + 1).padStart(2, "0")}-${s.id}.mp4`), a, b, key: createHash("sha1").update(JSON.stringify([s, subs]) + common).digest("hex") };
    });
    const todo = jobs.filter((j) => !(existsSync(j.file) && existsSync(`${j.file}.key`) && readFileSync(`${j.file}.key`, "utf8") === j.key));
    log(`шкала: сцен ${tl.scenes.length}, ${tl.total.toFixed(1)} с, ${tl.format}${jobs.length - todo.length ? `, готовых кусков ${jobs.length - todo.length}` : ""}`);
    if (todo.length) await draw(tl, todo, { work, project, draft: o.draft, log, ...(o.signal ? { signal: o.signal } : {}) });

    const { file: sound, loud } = await makeSound(tl, project, parts);
    const list = path.join(parts, "list.txt"), video = path.join(o.out, "video.mp4"), raw = path.join(parts, "video.part.mp4");
    writeFileSync(list, jobs.map((j) => `file '${j.file.replaceAll("'", "'\\''")}'`).join("\n"));
    await ffmpeg("-f", "concat", "-safe", 0, "-i", list, "-i", sound, "-map", "0:v:0", "-map", "1:a:0", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-t", tl.total.toFixed(4), "-movflags", "+faststart", raw);
    copyFileSync(raw, video); rmSync(raw);
    writeFileSync(path.join(o.out, "video.srt"), srt(words));
    await sheet(video, tl, path.join(o.out, "sheet.jpg"));
    const report = await inspect(video, tl, project, o.draft, loud === null);
    writeFileSync(path.join(o.out, "report.json"), JSON.stringify(report, null, 2) + "\n");
    return report;
  } finally {
    if (before === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = before;
    rmSync(tmp, { recursive: true, force: true });
    if (!keep) rmSync(work, { recursive: true, force: true });
  }
}

type Job = { id: string; file: string; a: number; b: number; key: string };
async function draw(tl: Timeline, jobs: Job[], o: { work: string; project: Project; draft: boolean; log: (s: string) => void; signal?: AbortSignal }) {
  const { renderMedia, selectComposition, makeCancelSignal } = await import("@remotion/renderer");
  const serveUrl = await makeBundle(o.work, o.project), browserExecutable = findChrome(), { cancelSignal, cancel } = makeCancelSignal();
  o.signal?.addEventListener("abort", () => cancel(), { once: true });
  const common = { serveUrl, inputProps: tl as unknown as Record<string, unknown>, browserExecutable, logLevel: "error" as const };
  const composition = await selectComposition({ ...common, id: "Film" }), all = jobs.reduce((n, j) => n + j.b - j.a + 1, 0), t0 = Date.now();
  let done = 0;
  for (const j of jobs) {
    const part = j.file.replace(/\.mp4$/, ".part.mp4");
    await renderMedia({
      ...common, composition, codec: "h264", outputLocation: part, muted: true, overwrite: true, frameRange: [j.a, j.b], cancelSignal, pixelFormat: "yuv420p", colorSpace: "bt709",
      crf: o.draft ? 27 : 17, scale: o.draft ? 0.5 : 1, imageFormat: "jpeg", jpegQuality: o.draft ? 80 : 94, x264Preset: o.draft ? "veryfast" : "medium",
      concurrency: threads(), offthreadVideoThreads: 2, ffmpegOverride: ({ args }) => [...args.slice(0, -1), "-threads", "4", args.at(-1)!],
    });
    renameSync(part, j.file); writeFileSync(`${j.file}.key`, j.key);
    done += j.b - j.a + 1;
    o.log(`кадры ${done}/${all}: ${j.id}, ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  }
}
/** Вкладок браузера сразу: по умолчанию две, чтобы за компьютером можно было работать; FILM_THREADS — больше. */
const threads = () => Math.max(1, Math.min(os.availableParallelism(), Number(process.env.FILM_THREADS) || 2));

/** Лист кадров: по кадру из каждой сцены и дальше равномерно, до 24 штук. */
async function sheet(video: string, tl: Timeline, out: string) {
  const n = Math.min(24, Math.max(8, Math.ceil(tl.total / 4))), at = Array.from({ length: n }, (_, i) => Math.min(Math.round(tl.total * tl.fps) - 1, Math.round(((i + 0.5) * tl.total * tl.fps) / n)));
  const cols = tl.format === "9x16" ? 8 : 4, rows = Math.ceil(n / cols);
  await ffmpeg("-threads", 4, "-i", video, "-vf", `select='${at.map((x) => `eq(n\\,${x})`).join("+")}',scale=${tl.format === "9x16" ? 270 : 480}:-2,tile=${cols}x${rows}:padding=6:color=0x1c2733`, "-fps_mode", "passthrough", "-frames:v", 1, "-q:v", 3, out);
}
