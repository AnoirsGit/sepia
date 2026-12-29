// Набор — надстройка владельца к движку: свой голос, свои кадры, петли фона, шрифт и вид. Описание зовёт набор по имени
// ("kit": "имя"), а лежит он папкой на этом ПК. По сети приходит только имя: что запускать и откуда брать код, решил тот, кто набор положил.
//   <набор>/kit.json   { "kit": 1, "title": "…", "look": {…}, "voice": { "argv": ["./voice.sh", "{in}", "{out}"] } }
//   <набор>/scenes/    свои кадры на React;  <набор>/media/ — клипы, петли, картинки, шрифт
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FilmError, KIT_ID, parseLook, type Film, type Look } from "./film.ts";

export type Kit = { id: string; dir: string; title: string; brand?: string; look?: Look; spell?: Record<string, string>; highlight?: string[]; voice?: { argv: string[]; timeoutMin: number } };
/** Программа голоса не справилась: виновато не описание. */
export class VoiceError extends Error {}

const own = fileURLToPath(new URL("../kits", import.meta.url));
/** Где лежат наборы: FILM_KITS (через «:») или ~/.config/sepia/film-kits; примеры из репозитория видны всегда. */
export const kitRoots = (): string[] => [...(process.env.FILM_KITS || path.join(os.homedir(), ".config/sepia/film-kits")).split(path.delimiter).filter(Boolean), own];

export function listKits(): string[] {
  const ids = kitRoots().filter((r) => existsSync(r)).flatMap((r) => readdirSync(r).filter((x) => KIT_ID.test(x) && existsSync(path.join(r, x, "kit.json"))));
  return [...new Set(ids)].sort();
}

const FIELDS = ["kit", "title", "brand", "look", "spell", "highlight", "voice"];
export function loadKit(id: string): Kit {
  const dir = kitRoots().map((r) => path.join(r, id)).find((d) => KIT_ID.test(id) && existsSync(path.join(d, "kit.json")));
  if (!dir) throw new FilmError([`«kit»: набора «${id}» на этом ПК нет; есть: ${listKits().join(", ") || "ни одного"}`]);
  const bad: string[] = [], where = `набор ${id}, kit.json`;
  let raw: Record<string, unknown>;
  try { raw = JSON.parse(readFileSync(path.join(dir, "kit.json"), "utf8")) as Record<string, unknown>; } catch (e) { throw new FilmError([`${where}: это не JSON — ${(e as Error).message}`]); }
  if (raw?.kit !== 1) throw new FilmError([`${where}: нужно «"kit": 1»`]);
  for (const k of Object.keys(raw)) if (!FIELDS.includes(k)) bad.push(`${where}: лишнее поле «${k}»`);
  if (typeof raw.title !== "string") bad.push(`${where}: нет поля «title»`);
  if (raw.brand !== undefined && typeof raw.brand !== "string") bad.push(`${where}: поле «brand» — строка`);
  if (raw.look !== undefined) bad.push(...parseLook(raw.look).map((x) => `${where}: ${x}`));
  if (raw.spell !== undefined && !(typeof raw.spell === "object" && raw.spell && Object.values(raw.spell).every((x) => typeof x === "string"))) bad.push(`${where}: поле «spell» — объект «строка: строка»`);
  if (raw.highlight !== undefined && !(Array.isArray(raw.highlight) && raw.highlight.every((x) => typeof x === "string"))) bad.push(`${where}: поле «highlight» — список строк`);
  const v = raw.voice as { argv?: unknown; timeoutMin?: unknown } | undefined, argv = v?.argv, limit = v?.timeoutMin ?? 60;
  if (v !== undefined) {
    if (!Array.isArray(argv) || !argv.length || !argv.every((x) => typeof x === "string") || !argv.includes("{in}") || !argv.includes("{out}")) bad.push(`${where}: «voice.argv» — программа и её аргументы, среди них "{in}" и "{out}"`);
    if (typeof limit !== "number" || !(limit > 0 && limit <= 360)) bad.push(`${where}: «voice.timeoutMin» — минуты, до 360`);
  }
  if (bad.length) throw new FilmError(bad);
  const { voice: _, kit: __, ...rest } = raw;
  return { ...(rest as Omit<Kit, "id" | "dir" | "voice">), id, dir, ...(v ? { voice: { argv: argv as string[], timeoutMin: limit as number } } : {}) };
}

/** Описание поверх набора: что сказано в описании, сильнее. */
export function dress(film: Film, kit: Kit): Film {
  const brand = film.brand ?? kit.brand;
  return {
    ...film, ...(brand === undefined ? {} : { brand }), look: { ...kit.look, ...film.look },
    spell: { ...kit.spell, ...film.spell }, highlight: [...(kit.highlight ?? []), ...(film.highlight ?? [])],
  };
}

/**
 * Озвучить описание программой набора. Вход — JSON { title, scenes: [{ id, say, clip? }] }, выход — папка в том же виде, что audio/
 * ролика. Готовое хранит сама программа: движок зовёт её каждый раз.
 */
export async function speak(kit: Kit, film: Film, work: string, o: { signal?: AbortSignal; log?: (line: string) => void } = {}): Promise<string> {
  const input = path.join(work, "voice.json"), out = path.join(work, "audio"), { argv, timeoutMin } = kit.voice!;
  mkdirSync(out, { recursive: true });
  writeFileSync(input, JSON.stringify({ title: film.title, scenes: film.scenes.filter((s) => s.say?.some((x) => x.trim())).map((s) => ({ id: s.id, say: s.say!.map((x) => x.replaceAll("**", "")), ...(s.clip ? { clip: s.clip } : {}) })) }, null, 1));
  const [cmd, ...args] = argv.map((x) => (x === "{in}" ? input : x === "{out}" ? out : x.startsWith("./") ? path.join(kit.dir, x) : x));
  o.log?.(`голос: набор ${kit.id}`);
  const t0 = Date.now(), tail: string[] = [];
  const code = await new Promise<number | null>((done, fail) => {
    const stop = AbortSignal.any([AbortSignal.timeout(timeoutMin * 60_000), ...(o.signal ? [o.signal] : [])]);
    const p = spawn(cmd!, args, { cwd: kit.dir, stdio: ["ignore", "pipe", "pipe"], signal: stop });
    for (const s of [p.stdout, p.stderr]) s.setEncoding("utf8").on("data", (x: string) => { tail.push(...x.split("\n").filter((l) => l.trim())); tail.splice(0, Math.max(0, tail.length - 5)); });
    p.on("error", (e) => fail(new VoiceError(o.signal?.aborted ? "голос остановлен" : stop.aborted ? `голос набора ${kit.id} не уложился в ${timeoutMin} мин` : `голос набора ${kit.id} не запустился: ${e.message}`)));
    p.on("close", done);
  });
  if (code !== 0) throw new VoiceError(`голос набора ${kit.id}: программа вышла с кодом ${code}${tail.length ? `: ${tail.join(" · ")}` : ""}`);
  if (!existsSync(path.join(out, "words.json"))) throw new VoiceError(`голос набора ${kit.id}: программа не оставила words.json`);
  o.log?.(`голос готов: ${((Date.now() - t0) / 1000).toFixed(0)} с`);
  return out;
}
