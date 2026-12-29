// ffmpeg и ffprobe: вызов, замер громкости, чтение звука. Ошибка программы — исключение с её же словами.
import { spawn } from "node:child_process";

export const SR = 48000;
type Out = { stdout: Buffer; stderr: string };
export function exec(cmd: string, args: string[]): Promise<Out> {
  return new Promise((ok, no) => {
    const p = spawn(cmd, args, { stdio: ["ignore", "pipe", "pipe"] }), out: Buffer[] = [], err: Buffer[] = [];
    p.stdout.on("data", (b: Buffer) => out.push(b));
    p.stderr.on("data", (b: Buffer) => err.push(b));
    p.on("error", (e: NodeJS.ErrnoException) => no(new Error(e.code === "ENOENT" ? `не нашлась программа ${cmd}: она нужна для сборки` : e.message)));
    p.on("close", (code) => { const stderr = Buffer.concat(err).toString(); if (code === 0) ok({ stdout: Buffer.concat(out), stderr }); else no(new Error(`${cmd}: код ${code}\n${stderr.trim().split("\n").slice(-6).join("\n")}`)); });
  });
}
export const ffmpeg = (...a: (string | number)[]) => exec("ffmpeg", ["-v", "error", "-y", "-filter_threads", "2", ...a.map(String)]);

/** Любой звук → 48 кГц, 16 бит, ch каналов. */
export async function pcm(file: string, ch: 1 | 2, rate = SR): Promise<Int16Array> {
  const { stdout } = await exec("ffmpeg", ["-v", "error", "-i", file, "-vn", "-ac", String(ch), "-ar", String(rate), "-f", "s16le", "-"]);
  return new Int16Array(stdout.buffer.slice(stdout.byteOffset, stdout.byteOffset + (stdout.byteLength & ~1)));
}
export function wav(x: Int16Array, ch: number): Buffer {
  const h = Buffer.alloc(44), n = x.byteLength;
  h.write("RIFF", 0); h.writeUInt32LE(36 + n, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(ch, 22);
  h.writeUInt32LE(SR, 24); h.writeUInt32LE(SR * ch * 2, 28); h.writeUInt16LE(ch * 2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(n, 40);
  return Buffer.concat([h, Buffer.from(x.buffer, x.byteOffset, n)]);
}
export type Loud = { lufs: number; peak: number };
export function readLoud(stderr: string): Loud {
  const s = stderr.slice(stderr.lastIndexOf("Summary:"));
  return { lufs: Number(/I:\s+(-?[\d.]+) LUFS/.exec(s)?.[1] ?? NaN), peak: Number(/Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(s)?.[1]?.replace("-inf", "-120") ?? NaN) };
}
export const loudness = async (file: string): Promise<Loud> => readLoud((await exec("ffmpeg", ["-hide_banner", "-nostats", "-i", file, "-vn", "-af", "ebur128=peak=true", "-f", "null", "-"])).stderr);

export type Probe = { width: number; height: number; fps: number; video: number; audio: number | null; bytes: number; hasAudio: boolean };
export async function probe(file: string): Promise<Probe> {
  const { stdout } = await exec("ffprobe", ["-v", "error", "-show_entries", "format=size,duration:stream=codec_type,width,height,avg_frame_rate,duration", "-of", "json", file]);
  const d = JSON.parse(stdout.toString()) as { format: { size: string; duration?: string }; streams: { codec_type: string; width?: number; height?: number; avg_frame_rate?: string; duration?: string }[] };
  const v = d.streams.find((s) => s.codec_type === "video"), a = d.streams.find((s) => s.codec_type === "audio"), [p = "0", q = "1"] = (v?.avg_frame_rate ?? "0/1").split("/");
  return { width: v?.width ?? 0, height: v?.height ?? 0, fps: Number(p) / Math.max(1, Number(q)), video: Number(v?.duration ?? d.format.duration ?? 0), audio: a ? Number(a.duration ?? 0) : null, bytes: Number(d.format.size), hasAudio: !!a };
}
