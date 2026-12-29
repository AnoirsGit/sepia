// Помощники анимации: всё считается от номера кадра, без состояния.
import { Easing, interpolate } from "remotion";

export const clamp = (x: number, a = 0, b = 1) => Math.min(b, Math.max(a, x));
export const mix = (a: number, b: number, t: number) => a + (b - a) * t;
export const E = {
  out: Easing.out(Easing.cubic),
  expo: Easing.out(Easing.exp),
  inOut: Easing.inOut(Easing.cubic),
  back: Easing.out(Easing.cubic),
  lin: (t: number) => t,
};
/** 0→1 начиная с кадра start за dur кадров. */
export const ramp = (f: number, start: number, dur = 14, ease: (t: number) => number = E.out) =>
  interpolate(f, [start, start + Math.max(1, dur)], [0, 1], { extrapolateLeft: "clamp", extrapolateRight: "clamp", easing: ease });
/** 1 внутри [a, b] с мягкими краями. */
export const win = (f: number, a: number, b: number, edge = 10) => Math.min(ramp(f, a, edge), 1 - ramp(f, b - edge, edge));
/** Повторяемый шум 0..1 по целому зерну. */
export const rnd = (seed: number) => { const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
