// Программа движка: check — разобрать описание и шкалу, render — собрать ролик. Коды выхода — в CONTRACT.md.
import { readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { FilmError, parseFilm, type Film } from "./film.ts";
import { loadProject } from "./project.ts";
import { dress, loadKit, speak, VoiceError } from "./kit.ts";
import { buildTimeline, notes, type Format } from "./timeline.ts";

const USAGE = `film check  --film film.json [--project папка] [--format 16x9|9x16] [--timeline]
film render --film film.json --out папка [--format 16x9|9x16] [--draft] [--project папка] [--work папка]
film render --job job.json --out папка`;
class Usage extends Error {}

const json = (file: string): unknown => {
  let text: string;
  try { text = readFileSync(file, "utf8"); } catch { throw new Usage(`не прочитать файл: ${file}`); }
  try { return JSON.parse(text); } catch (e) { throw new FilmError([`${path.basename(file)}: это не JSON — ${(e as Error).message}`]); }
};
const formatOf = (x: unknown): Format => { if (x === undefined || x === "" || x === "16x9") return "16x9"; if (x === "9x16") return "9x16"; throw new Usage(`формат — 16x9 или 9x16, а не «${String(x)}»`); };

/** Задание очереди: описание лежит строкой, настройки рядом — в корне или в `params`. */
function fromJob(file: string): { film: Film; format: Format; draft: boolean } {
  const raw = json(file) as Record<string, unknown>, p = (raw.film === undefined && typeof raw.params === "object" && raw.params ? raw.params : raw) as Record<string, unknown>;
  let film: unknown = p.film;
  if (typeof film === "string") try { film = JSON.parse(film); } catch (e) { throw new FilmError([`описание ролика — не JSON: ${(e as Error).message}`]); }
  if (p.quality !== undefined && p.quality !== "draft" && p.quality !== "final") throw new Usage(`качество — draft или final, а не «${String(p.quality)}»`);
  return { film: parseFilm(film), format: formatOf(p.format), draft: p.quality === "draft" };
}

async function main(argv: string[]): Promise<number> {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: {
      film: { type: "string" }, job: { type: "string" }, out: { type: "string" }, format: { type: "string" }, project: { type: "string" }, work: { type: "string" },
      draft: { type: "boolean", default: false }, timeline: { type: "boolean", default: false }, help: { type: "boolean", default: false },
    } });
  } catch (e) { throw new Usage((e as Error).message); }
  const { values: v, positionals: [command, ...rest] } = parsed;
  if (v.help) { console.log(USAGE); return 0; }
  if ((command !== "check" && command !== "render") || rest.length) throw new Usage("команда — check или render");
  if (!!v.film === !!v.job) throw new Usage("нужно одно из двух: --film или --job");
  if (v.job && v.project) throw new Usage("--project с --job не бывает: в очередь уходит только описание");

  const job = v.job ? fromJob(v.job) : { film: parseFilm(json(v.film!)), format: formatOf(v.format), draft: v.draft };
  const kit = job.film.kit === undefined ? undefined : loadKit(job.film.kit), film = kit ? dress(job.film, kit) : job.film;
  if (kit && v.project) throw new Usage("одно из двух: --project или набор («kit» в описании)");
  const dir = kit?.dir ?? (v.project ? path.resolve(v.project) : undefined);
  const silent = await loadProject(film, dir, kit ? null : undefined); // ошибки описания — до голоса: он бывает долгим
  if (command === "check") {
    const { tl } = buildTimeline(film, job.format, silent);
    if (v.timeline) console.log(JSON.stringify(tl, null, 1));
    else console.log(`годится: сцен ${tl.scenes.length}, ${tl.total.toFixed(1)} с${silent.voice ? "" : ` (${kit?.voice ? `озвучит набор ${kit.id}, пока` : "озвучки нет,"} время — по длине текста)`}`);
    if (!v.timeline) for (const n of notes(tl)) console.log(`замечание — ${n}`);
    return 0;
  }
  if (!v.out) throw new Usage("нужна папка --out");
  try { os.setPriority(10); } catch { /* не дали — рендерим с обычным приоритетом */ }
  const stop = new AbortController(), out = path.resolve(v.out), work = v.work ? path.resolve(v.work) : undefined, log = (x: string) => console.log(x);
  for (const s of ["SIGINT", "SIGTERM"] as const) process.once(s, () => stop.abort());
  let project = silent;
  if (kit?.voice) {
    buildTimeline(film, job.format, silent);
    const temp = path.join(out, ".film");
    try { project = await loadProject(film, dir, await speak(kit, film, path.join(work ?? temp, "voice"), { signal: stop.signal, log })); }
    finally { if (!work && project === silent) rmSync(temp, { recursive: true, force: true }); }
  }
  const { render } = await import("./render.ts");
  const report = await render(film, project, { out, format: job.format, draft: job.draft, signal: stop.signal, log, ...(work ? { work } : {}) });
  for (const c of report.checks) console.log(`${c.ok ? "ок " : "НЕТ"} ${c.name}: ${c.value}`);
  console.log(`${report.ok ? "готово" : "собрано, но проверку не прошло"}: ${path.join(out, "video.mp4")}, ${report.seconds} с`);
  return report.ok ? 0 : 4;
}

/** Выход после того, как вывод дочитан: в трубу помещается 64 КБ, а шкала длинного ролика больше. */
const leave = (code: number): void => { process.stdout.write("", () => process.stderr.write("", () => process.exit(code))); };

main(process.argv.slice(2)).then(leave, (e: unknown) => {
  if (e instanceof FilmError) { for (const p of e.problems) console.error(p); return leave(1); }
  if (e instanceof Usage) { console.error(`${e.message}\n\n${USAGE}`); return leave(2); }
  if (e instanceof VoiceError) { console.error(e.message); return leave(5); }
  console.error(e instanceof Error ? e.stack ?? e.message : String(e));
  leave(3);
});
