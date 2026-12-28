// Вид: палитра, шрифты, размеры. Янтарный — о чём сейчас речь, красный — беда, зелёный — решено; остальное нейтральное.
import { continueRender, delayRender, staticFile } from "remotion";
import type { Tone } from "../film.ts";

export const K = {
  bg: "#04070c", panel: "rgba(7,15,25,0.86)", solid: "#0b1725", line: "#24476a", grid: "#12263a",
  text: "#e6f1fb", dim: "#9dbbd3", mute: "#5f84a1", green: "#3dffa2", amber: "#ffb52e", red: "#ff4d5e",
};
export const F = { sans: "FilmSans, sans-serif", mono: "FilmMono, monospace", subs: "FilmSubs, FilmSans, sans-serif" };

const load = (family: string, url: string, weight: string) => {
  const wait = delayRender(`шрифт ${family}`), face = new FontFace(family, `url("${url}")`, { weight });
  return face.load().then(() => { document.fonts.add(face); continueRender(wait); });
};
/** Обещание, что буквы уже своей ширины: до него мерить текст нельзя. */
export const fontsReady: Promise<unknown> = typeof document === "undefined" ? Promise.resolve() : Promise.all([
  load("FilmMono", staticFile("fonts/JetBrainsMono.ttf"), "100 800"),
  load("FilmSans", staticFile("fonts/Onest.ttf"), "100 900"),
]);
let subs: Promise<unknown> | null = null;
export const loadSubsFont = (file: string) => (subs ??= load("FilmSubs", staticFile(file), "100 900"));

/** Главный цвет — тот, которым показано «о чём речь»; его можно сменить в описании. */
export const colors = (accent: string) => (t: Tone | undefined, other: Tone = "text"): string => { const k = t ?? other; return k === "amber" && accent ? accent : K[k]; };
export const glow = (c: string, r = 18) => `0 0 ${r}px ${c}88`;
export const hexA = (hex: string, a: number) => { const n = parseInt(hex.slice(1), 16); return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.max(0, Math.min(1, a))})`; };
/** Размеры в точках кадра: 1080 по короткой стороне. Меньше 28 (в 9:16 — 40) на телефоне не прочесть. */
export const SIZE = { h: { xl: 140, l: 76, m: 50, s: 34 }, v: { xl: 150, l: 80, m: 54, s: 42 } };
export type Rect = [number, number, number, number];
