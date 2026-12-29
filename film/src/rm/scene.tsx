// Сцена изнутри: кадр, якоря, формат. Всё время кадры берут отсюда — ни одной секунды «на глаз».
import React, { createContext, useContext } from "react";
import { useCurrentFrame } from "remotion";
import type { TScene, Timeline } from "../timeline.ts";
import { E, ramp } from "./anim.ts";

type Ctx = { scene: TScene; index: number; count: number; fps: number; frames: number; tl: Timeline; abs0: number };
const C = createContext<Ctx | null>(null);
export const SceneProvider = C.Provider;
/** Деталь появляется чуть раньше слова: глаз успевает к моменту, когда слово прозвучало. */
export const LEAD = 3;

type Cue = string | number;
export const useS = () => {
  const ctx = useContext(C);
  if (!ctx) throw new Error("useS вне сцены");
  const f = useCurrentFrame(), { scene, fps, frames, tl } = ctx, v = tl.format === "9x16";
  /** кадр якоря: имя из «cues» сцены или секунда от её начала */
  const c = (cue: Cue): number => {
    const t = typeof cue === "number" ? cue : scene.cues[cue];
    if (t === undefined) throw new Error(`сцена ${scene.id}: нет якоря «${cue}» в «cues»`);
    return Math.max(0, Math.round(t * fps) - LEAD);
  };
  const has = (name: string) => scene.cues[name] !== undefined;
  return {
    ...ctx, f, v, c, has, dur: frames,
    W: v ? 1080 : 1920, H: v ? 1920 : 1080,
    /** значение по формату: 16:9 или 9:16 */
    pick: <A,>(h: A, tall: A): A => (v ? tall : h),
    /** 0→1 от якоря */
    on: (cue: Cue, d = 14, ease: (t: number) => number = E.out, shift = 0) => ramp(f, c(cue) + shift, d, ease),
    /** как on, но 0, если такого якоря у сцены нет */
    may: (name: string, d = 14, ease: (t: number) => number = E.out, shift = 0) => (has(name) ? ramp(f, c(name) + shift, d, ease) : 0),
    /** якорь уже прозвучал */
    past: (cue: Cue, shift = 0) => f >= c(cue) + shift,
    /** ступень кадра: встаёт на from за 0,3 с, уходит на to; null — с начала сцены */
    step: (from: Cue | null, to?: Cue | null) => (from === null ? 1 : ramp(f, c(from), 9)) * (to === undefined || to === null ? 1 : 1 - ramp(f, c(to) - 2, 6)),
    /** ярко, пока речь об этом: до from ничего, после to — приглушено */
    lit: (from: Cue, to?: Cue | null, dim = 0.42) => ramp(f, c(from), 9) * (to === undefined || to === null ? 1 : 1 - (1 - dim) * ramp(f, c(to), 9)),
    /** 0→1 ровно за время между двумя якорями */
    run: (a: Cue, b: Cue) => ramp(f, c(a), Math.max(1, c(b) - c(a)), E.lin),
    /** 1 между двумя якорями, с мягкими краями */
    between: (a: Cue, b: Cue, edge = 12) => Math.min(ramp(f, c(a), edge), 1 - ramp(f, c(b), edge)),
    /** кадр всего ролика: фон не прыгает на склейках */
    af: f + ctx.abs0,
    t: f / fps,
  };
};
export type S = ReturnType<typeof useS>;
export const SceneBox: React.FC<{ ctx: Ctx; children: React.ReactNode }> = ({ ctx, children }) => <SceneProvider value={ctx}>{children}</SceneProvider>;
