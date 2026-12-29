// Кадры → ролик: проверка снятого и сборка mp4. Нужны ffmpeg и ffprobe, карта — нет.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type { Look } from "./scene.ts";

export class FramesError extends Error {}
export const frameName = (n: number): string => `f${String(n).padStart(5, "0")}.png`;

function exec(cmd: string, args: string[], onData?: (b: Buffer) => void): Promise<string> {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }), out: Buffer[] = [], err: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => (onData ? onData(b) : out.push(b)));
    p.stderr.on("data", (b: Buffer) => err.push(b));
    p.on("error", (e: NodeJS.ErrnoException) => no(new FramesError(e.code === "ENOENT" ? `не нашлась программа ${cmd}: она собирает ролик` : e.message)));
    p.on("close", (c) => (c === 0 ? ok(Buffer.concat(out).toString()) : no(new FramesError(`${cmd}: код ${c}\n${Buffer.concat(err).toString().trim().split("\n").slice(-6).join("\n")}`))));
  });
}

/** Размер PNG — из заголовка: картинку ради него не разбираем. */
function pngSize(file: string): string {
  const b = Buffer.alloc(24), fd = openSync(file, "r");
  try { readSync(fd, b, 0, 24, 0); } finally { closeSync(fd); }
  return b.toString("latin1", 1, 4) === "PNG" ? `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}` : "не PNG";
}

const FLAT = 3;      // клетки кадра отличаются не больше — кадр ровный: зерно в клетке усредняется, предмет даёт десятки
const STUB = 2;      // столько клеток цвета заглушки — уже не случайность
export type Verdict = { problems: string[]; notes: string[] };

/**
 * Все ли кадры на месте, того ли размера, не пустые ли (один ровный цвет) и нет ли заглушек Unity: розовая — ошибка шейдера, голубая —
 * шейдер не успел собраться. Стоящий кадр — замечание: пауза в сцене бывает задумана.
 */
export async function checkFrames(dir: string, first: number, last: number, look: Look): Promise<Verdict> {
  const problems: string[] = [], notes: string[] = [];
  for (let f = first; f <= last; f++) {
    const file = path.join(dir, frameName(f));
    if (!existsSync(file)) problems.push(`кадра ${f} нет`);
    else { const s = pngSize(file); if (s !== `${look.width}x${look.height}`) problems.push(`кадр ${f}: размер ${s}, а заказан ${look.width}x${look.height}`); }
  }
  if (problems.length) return { problems, notes };
  // каждый кадр — сеткой средних цветов 160×90; крупные клетки 5×5 решают, ровный ли он
  const [w, h] = look.width > look.height ? [160, 90] : [90, 160], size = w * h * 3;
  let rest: Buffer = Buffer.alloc(0), prev: Buffer | null = null, f = first, still = 0;
  const settle = () => { if (still >= 30) notes.push(`кадры ${f - still - 1}-${f - 1} одинаковые: ${still + 1} подряд`); still = 0; };
  const one = (px: Buffer) => {
    let pink = 0, cyan = 0;
    const sum = new Float64Array((w / 5) * (h / 5) * 3);
    for (let i = 0; i < w * h; i++) {
      const r = px[i * 3]!, g = px[i * 3 + 1]!, b = px[i * 3 + 2]!, c = (Math.floor(Math.floor(i / w) / 5) * (w / 5) + Math.floor((i % w) / 5)) * 3;
      if (r > 250 && g < 5 && b > 250) pink++;      // ровно цвет заглушки: яркий предмет сцены под него не попадёт
      if (r < 5 && g > 250 && b > 250) cyan++;
      sum[c]! += r / 25; sum[c + 1]! += g / 25; sum[c + 2]! += b / 25;
    }
    if (Math.max(pink, cyan) >= STUB) problems.push(`кадр ${f}: ${pink > cyan ? "розовая заглушка — ошибка шейдера" : "голубая заглушка — шейдер не собрался"}`);
    const spread = [0, 1, 2].map((k) => { let lo = 255, hi = 0; for (let i = k; i < sum.length; i += 3) { lo = Math.min(lo, sum[i]!); hi = Math.max(hi, sum[i]!); } return hi - lo; });
    if (Math.max(...spread) <= FLAT) problems.push(`кадр ${f}: пустой, весь одного цвета`);
    if (prev?.equals(px)) still++; else settle();
    prev = px; f++;
  };
  await exec("ffmpeg", ["-v", "error", "-start_number", String(first), "-i", path.join(dir, "f%05d.png"), "-frames:v", String(last - first + 1), "-vf", `scale=${w}:${h}:flags=area`, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], (b) => {
    rest = Buffer.concat([rest, b]);
    for (; rest.length >= size; rest = rest.subarray(size)) one(Buffer.from(rest.subarray(0, size)));
  });
  settle();
  if (f !== last + 1) problems.push(`прочлось кадров ${f - first} из ${last - first + 1}`);
  return { problems, notes };
}

/** Кадры в mp4 без звука и рядом лист из двенадцати кадров — посмотреть, не открывая ролик. */
export async function pack(dir: string, first: number, last: number, fps: number, look: Look, out: string): Promise<{ file: string; sheet: string }> {
  const n = last - first + 1, file = path.join(out, "video.mp4"), sheet = path.join(out, "sheet.jpg"), src = ["-start_number", String(first), "-i", path.join(dir, "f%05d.png")];
  await exec("ffmpeg", ["-v", "error", "-y", "-framerate", String(fps), ...src, "-frames:v", String(n), "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
    "-c:v", "libx264", "-preset", "medium", "-crf", String(look.crf), "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709", "-movflags", "+faststart", file]);
  const got = Number(await exec("ffprobe", ["-v", "error", "-count_packets", "-select_streams", "v:0", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", file]));
  if (got !== n) throw new FramesError(`в ролике кадров ${got}, а снято ${n}`);
  const step = Math.max(1, Math.floor(n / 12));
  await exec("ffmpeg", ["-v", "error", "-y", ...src, "-vf", `select='not(mod(n\\,${step}))',scale=${look.width > look.height ? 480 : 270}:-2,tile=4x3:padding=4:color=white`, "-frames:v", "1", "-q:v", "3", sheet]);
  return { file, sheet };
}
