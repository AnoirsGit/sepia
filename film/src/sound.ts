// Звук ролика: дорожки голоса и клипов на своих местах шкалы, один сдвиг громкости, мягкий лимитер. Другой обработки нет.
import { rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ffmpeg, loudness, pcm, SR, wav, type Loud } from "./ffmpeg.ts";
import { mediaFile, type Project } from "./project.ts";
import { FPS, type Timeline } from "./timeline.ts";

const PEAK = -1.5;
/** wav → wav нужной громкости. */
async function level(from: string, to: string, lufs: number): Promise<Loud> {
  const { lufs: now, peak } = await loudness(from), gain = lufs - now;
  const limit = peak + gain > PEAK ? ",alimiter=limit=0.78:level=false:latency=true:attack=4:release=60" : "";
  await ffmpeg("-i", from, "-af", `volume=${gain.toFixed(2)}dB${limit}`, "-ar", SR, "-c:a", "pcm_s16le", to);
  return loudness(to);
}
const put = (bed: Int32Array, x: Int16Array, at: number, ch: 1 | 2) => {
  const n = x.length / ch, i0 = Math.round(at * SR);
  for (let i = 0; i < n; i++) { const k = 2 * (i0 + i); if (k + 1 >= bed.length) break; bed[k]! += x[i * ch]!; bed[k + 1]! += x[i * ch + (ch - 1)]!; }
};
const flat = (bed: Int32Array) => Int16Array.from(bed, (v) => Math.max(-32768, Math.min(32767, v)));

/** Собирает звук в work/sound.wav. Ни голоса, ни клипов — тишина: дорожка нужна, чтобы файл открывался везде одинаково. */
export async function makeSound(tl: Timeline, project: Project, work: string): Promise<{ file: string; loud: Loud | null }> {
  const size = Math.round(tl.total * FPS) * (SR / FPS) * 2, file = path.join(work, "sound.wav"), sum = new Int32Array(size);
  const layers: { name: string; bed: Int32Array }[] = [], voiced = tl.scenes.filter((s) => project.tracks[s.id] && s.voice);
  if (voiced.length) {
    const bed = new Int32Array(size);
    for (const s of voiced) put(bed, project.tracks[s.id]!.pcm, s.start + s.head, 1);
    layers.push({ name: "voice", bed });
  }
  for (const s of tl.scenes) if (s.clip && !project.tracks[s.id]) {
    const src = mediaFile(project.dir!, s.clip)!;
    const x = await pcm(src, 2).catch(() => new Int16Array());
    if (!x.some((v) => Math.abs(v) > 60)) continue;
    const bed = new Int32Array(size);
    put(bed, x.subarray(0, Math.round((s.end - s.start) * SR) * 2), s.start, 2);
    layers.push({ name: `clip-${s.id}`, bed });
  }
  if (!layers.length) { writeFileSync(file, wav(new Int16Array(size), 2)); return { file, loud: null }; }
  // голос и каждый клип выравниваются по отдельности: иначе громкий клип утянул бы голос вниз
  for (const { name, bed } of layers) {
    const raw = path.join(work, `${name}.raw.wav`), done = path.join(work, `${name}.wav`);
    writeFileSync(raw, wav(flat(bed), 2));
    await level(raw, done, tl.look.lufs);
    const x = await pcm(done, 2);
    for (let i = 0; i < Math.min(x.length, size); i++) sum[i]! += x[i]!;
    rmSync(raw); rmSync(done);
  }
  writeFileSync(file, wav(flat(sum), 2));
  return { file, loud: await loudness(file) };
}
