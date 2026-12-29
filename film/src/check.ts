// Приёмка готового файла: размер, частота, длина, громкость, чёрные и стоящие кадры, голос на своём месте.
import { exec, pcm, probe, readLoud } from "./ffmpeg.ts";
import type { Project } from "./project.ts";
import { FPS, type Timeline } from "./timeline.ts";

export type Check = { name: string; ok: boolean; value: string };
export type Report = {
  ok: boolean; format: string; quality: "draft" | "final"; seconds: number; width: number; height: number; bytes: number; voice: boolean;
  lufs: number | null; peak: number | null; scenes: { id: string; start: number; end: number }[]; checks: Check[];
};
const RATE = 8000, HOP = 40; // 5 мс
const envelope = (x: Int16Array) => { const n = Math.floor(x.length / HOP), e = new Float64Array(n); for (let i = 0; i < n; i++) { let s = 0; for (let k = 0; k < HOP; k++) s += x[i * HOP + k]! ** 2; e[i] = Math.sqrt(s / HOP); } return e; };
/** На сколько миллисекунд дорожка в готовом файле сдвинута от шкалы: лучшее совпадение громкости по 5 мс. */
export function shift(all: Float64Array, part: Float64Array, at: number): number {
  const i0 = Math.round((at * RATE) / HOP), reach = 60, n = Math.min(part.length, 2400);
  let best = -Infinity, lag = 0;
  for (let d = -reach; d <= reach; d++) {
    let dot = 0, a = 0, b = 0;
    for (let i = 0; i < n; i++) { const p = part[i]!, q = all[i0 + d + i] ?? 0; dot += p * q; a += p * p; b += q * q; }
    const c = dot / Math.sqrt(a * b || 1);
    if (c > best + 1e-9) { best = c; lag = d; }
  }
  return (lag * HOP * 1000) / RATE;
}

/** silent — в ролик не легло ни одной дорожки (так сказала сборка звука): мерить громкость нечего. */
export async function inspect(file: string, tl: Timeline, project: Project, draft: boolean, silent: boolean): Promise<Report> {
  const p = await probe(file), k = draft ? 0.5 : 1, [W, H] = tl.format === "9x16" ? [1080 * k, 1920 * k] : [1920 * k, 1080 * k];
  const { stderr } = await exec("ffmpeg", ["-hide_banner", "-nostats", "-threads", "4", "-i", file, "-vf", "blackdetect=d=0.2:pix_th=0.04,freezedetect=n=0.0002:d=3", "-af", "ebur128=peak=true:framelog=quiet", "-f", "null", "-"]);
  const loud = readLoud(stderr), checks: Check[] = [];
  const add = (name: string, ok: boolean, value: string) => checks.push({ name, ok, value });
  add("размер", p.width === W && p.height === H, `${p.width}×${p.height}`);
  add("частота", Math.abs(p.fps - FPS) < 0.01, `${p.fps.toFixed(2)} к/с`);
  add("длина по шкале", Math.abs(p.video - tl.total) <= 0.05, `${p.video.toFixed(2)} из ${tl.total.toFixed(2)} с`);
  add("звук той же длины", p.audio !== null && Math.abs(p.audio - p.video) <= 0.08, p.audio === null ? "звука нет" : `${p.audio.toFixed(2)} с`);
  if (!silent) {
    add("громкость", Math.abs(loud.lufs - tl.look.lufs) <= 1, `${loud.lufs.toFixed(1)} LUFS, нужно ${tl.look.lufs}`);
    add("пик", loud.peak <= -1, `${loud.peak.toFixed(1)} dBTP`);
  }
  const black = [...stderr.matchAll(/black_start:(\S+)/g)].map((m) => m[1]), still = [...stderr.matchAll(/freeze_start: (\S+)/g)].map((m) => m[1]);
  add("чёрных кадров нет", !black.length, black.length ? `с ${black.join(", ")} с` : "нет");
  // клип — чужой материал: стоять в нём кадр имеет право
  const frozen = still.filter((t) => { const s = tl.scenes.find((x) => Number(t) >= x.start && Number(t) < x.end); return s?.kind !== "clip"; });
  add("картинка не стоит", !frozen.length, frozen.length ? `с ${frozen.join(", ")} с` : "движется");
  const voiced = tl.scenes.filter((s) => project.tracks[s.id] && s.voice);
  if (voiced.length) {
    const all = envelope(await pcm(file, 1, RATE)), lags = voiced.map((s) => {
      const x = project.tracks[s.id]!.pcm, low = new Int16Array(Math.floor(x.length / 6));
      for (let i = 0; i < low.length; i++) { let m = 0; for (let j = 0; j < 6; j++) m += x[i * 6 + j]!; low[i] = m / 6; }
      return { id: s.id, ms: shift(all, envelope(low), s.start + s.head) };
    }), bad = lags.filter((l) => Math.abs(l.ms) > 40);
    add("голос на своём месте", !bad.length, bad.length ? bad.map((l) => `${l.id}: ${l.ms} мс`).join(", ") : `±${Math.max(...lags.map((l) => Math.abs(l.ms)))} мс`);
  }
  return {
    ok: checks.every((c) => c.ok), format: tl.format, quality: draft ? "draft" : "final", seconds: +p.video.toFixed(2), width: p.width, height: p.height, bytes: p.bytes, voice: voiced.length > 0,
    lufs: silent ? null : loud.lufs, peak: silent ? null : loud.peak, scenes: tl.scenes.map(({ id, start, end }) => ({ id, start: +start.toFixed(2), end: +end.toFixed(2) })), checks,
  };
}
