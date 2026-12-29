// Папка ролика: озвучка, клипы, петли фона. Всё необязательно — без папки ролик собирается из одного описания.
//   audio/voice.wav + audio/words.json — вся озвучка подряд; слова [{w,start,end,scene}]
//   audio/<сцена>.wav + audio/words.json — по дорожке на сцену; слова {"<сцена>": [{w,start,end}]}
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import { pcm, probe, SR } from "./ffmpeg.ts";
import { FilmError, type Film } from "./film.ts";
import type { Sources, Voice } from "./timeline.ts";

type W = { w: string; start: number; end: number; scene?: string };
export type Track = Voice & { pcm: Int16Array };
export type Project = Sources & { dir?: string; tracks: Record<string, Track>; code: boolean };

const LEAD = 0.06, END = 0.12; // сколько звука остаётся вокруг слов
/** Кусок записи с мягкими краями: рез посреди тишины не щёлкает. */
function piece(x: Int16Array, from: number, to: number): Int16Array {
  const out = x.slice(Math.max(0, Math.round(from * SR)), Math.min(x.length, Math.round(to * SR))), a = Math.min(out.length, Math.round(0.008 * SR)), b = Math.min(out.length, Math.round(0.03 * SR));
  for (let i = 0; i < a; i++) out[i] = out[i]! * (i / a);
  for (let i = 0; i < b; i++) out[out.length - 1 - i] = out[out.length - 1 - i]! * (i / b);
  return out;
}
/** Файл внутри media/: имена из описания наружу папки не выводят. */
export function mediaFile(dir: string, name: string): string | null {
  const root = path.join(dir, "media"), file = path.join(root, name);
  if (path.relative(root, file).startsWith("..") || !existsSync(file)) return null;
  return realpathSync(file);
}

/** audio — где озвучка; по умолчанию audio/ папки ролика, null — озвучки нет (набор ещё не говорил). */
export async function loadProject(film: Film, dir?: string, audio: string | null = dir ? path.join(dir, "audio") : null): Promise<Project> {
  const bad: string[] = [], tracks: Record<string, Track> = {}, clips: Record<string, number> = {}, loops: Record<string, number> = {};
  if (!dir) {
    for (const s of film.scenes) {
      if (s.component) bad.push(`сцена ${s.id}: «component» — кадр из папки ролика, нужен --project или набор`);
      if (s.clip) bad.push(`сцена ${s.id}: «clip» — файл из папки ролика, нужен --project или набор`);
      if (/^(loop|image):/.test(s.background ?? "")) bad.push(`сцена ${s.id}: фон «${s.background}» лежит в папке ролика, нужен --project или набор`);
      if (s.beats?.some((b) => b.items.some((i) => i.type === "image"))) bad.push(`сцена ${s.id}: картинка лежит в папке ролика, нужен --project или набор`);
    }
    if (film.look?.subsFont) bad.push("look: свой шрифт субтитров лежит в папке ролика, нужен --project или набор");
    if (bad.length) throw new FilmError(bad);
    return { tracks, code: false };
  }
  if (!existsSync(dir) || !statSync(dir).isDirectory()) throw new FilmError([`папки ролика нет: ${dir}`]);
  const need = (where: string, name: string) => { const f = mediaFile(dir, name); if (!f) bad.push(`${where}: нет файла media/${name}`); return f; };
  for (const s of film.scenes) {
    if (s.clip) { const f = need(`сцена ${s.id}`, s.clip); if (f) clips[s.clip] = (await probe(f)).video; }
    const bg = s.background ?? "";
    if (bg.startsWith("image:")) need(`сцена ${s.id}`, bg.slice(6));
    if (bg.startsWith("loop:")) {
      const name = bg.slice(5), folder = need(`сцена ${s.id}`, name);
      if (folder) loops[name] = readdirSync(folder).filter((x) => /^f_\d{5}\.jpg$/.test(x)).length;
      if (folder && !loops[name]) bad.push(`сцена ${s.id}: в media/${name} нет кадров f_00000.jpg`);
    }
    for (const b of s.beats ?? []) for (const i of b.items) if (i.type === "image") need(`сцена ${s.id}`, i.src);
  }
  // свои кадры могут взять любую петлю папки, не только названную в «background»
  const media = path.join(dir, "media");
  if (existsSync(media)) for (const x of readdirSync(media)) if (!(x in loops) && existsSync(path.join(media, x, "f_00000.jpg"))) loops[x] = readdirSync(path.join(media, x)).filter((y) => /^f_\d{5}\.jpg$/.test(y)).length;
  if (film.look?.subsFont) need("look", film.look.subsFont);
  const code = existsSync(path.join(dir, "scenes/index.tsx"));
  if (!code && film.scenes.some((s) => s.component)) bad.push("в папке ролика нет scenes/index.tsx, а описание зовёт свои кадры");

  const wordsFile = audio ? path.join(audio, "words.json") : "";
  // у клипа свой звук: в озвучке у него бывают только слова — для субтитров
  let voice: Record<string, Voice> | undefined;
  if (wordsFile && existsSync(wordsFile)) {
    const raw = JSON.parse(readFileSync(wordsFile, "utf8")) as W[] | Record<string, W[]>;
    voice = {};
    if (Array.isArray(raw)) {
      const file = path.join(audio!, "voice.wav");
      if (!existsSync(file)) throw new FilmError(["есть audio/words.json, но нет audio/voice.wav"]);
      const x = await pcm(file, 1);
      const spans = film.scenes.map((s) => raw.filter((w) => w.scene === s.id)).filter((ws) => ws.length).sort((a, b) => a[0]!.start - b[0]!.start);
      spans.forEach((ws, i) => {
        const a = ws[0]!.start, b = ws.at(-1)!.end, prev = spans[i - 1]?.at(-1)!.end ?? 0, next = spans[i + 1]?.[0]!.start ?? x.length / SR;
        const from = Math.max(0, a - LEAD, (prev + a) / 2), to = Math.min(x.length / SR, b + END, (b + next) / 2), cut = piece(x, from, to);
        tracks[ws[0]!.scene!] = { pcm: cut, dur: cut.length / SR, words: ws.map((w) => ({ w: w.w, start: +(w.start - from).toFixed(3), end: +(w.end - from).toFixed(3) })) };
      });
    } else for (const [id, words] of Object.entries(raw)) {
      const file = path.join(audio!, `${id}.wav`), scene = film.scenes.find((s) => s.id === id);
      if (!scene) continue;
      if (scene.clip && !existsSync(file)) { voice[id] = { words, dur: words.at(-1)?.end ?? 0 }; continue; }
      if (!existsSync(file)) { bad.push(`сцена ${id}: слова озвучки есть, а audio/${id}.wav нет`); continue; }
      const x = await pcm(file, 1);
      tracks[id] = { pcm: x, dur: x.length / SR, words };
    }
    Object.assign(voice, tracks);
  }
  if (bad.length) throw new FilmError(bad);
  return { dir, tracks, code, clips, loops, ...(voice ? { voice } : {}) };
}
