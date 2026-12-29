// Общая рамка поверх сцен: чей ролик и где мы в нём. 16:9 — верхняя полоса с отметками глав, 9:16 — название сверху.
// Первая сцена открывается заставкой: чей ролик и про что, видно с первого кадра.
import React from "react";
import { AbsoluteFill, useCurrentFrame } from "remotion";
import type { TScene, Timeline } from "../timeline.ts";
import { clamp, E, ramp } from "./anim.ts";
import { colors, F, hexA, K } from "./look.ts";

export const BAR = 72;
export const sceneAt = (tl: Timeline, frame: number): TScene => tl.scenes.find((s) => frame / tl.fps < s.end - 1e-6) ?? tl.scenes.at(-1)!;
/** Сколько каждой главы уже прошло, 0..1. */
export const progress = (tl: Timeline, t: number) => tl.chapters.map((_, i) => {
  const mine = tl.scenes.filter((s) => s.chapter === i + 1);
  if (!mine.length) return 0;
  const a = Math.min(...mine.map((s) => s.start)), b = Math.max(...mine.map((s) => s.end));
  return t < a ? 0 : clamp((t - a) / (b - a), 0.02, 1);
});
const openingAt = (tl: Timeline, f: number) => { const end = tl.scenes[0]?.opening ?? 0; return end ? 1 - ramp(f, Math.round(end * tl.fps) - 12, 12, E.inOut) : 0; };

export const Bar: React.FC<{ tl: Timeline }> = ({ tl }) => {
  const f = useCurrentFrame(), col = colors(tl.look.accent), amber = col("amber"), p = progress(tl, f / tl.fps), n = p.length, now = sceneAt(tl, f).chapter - 1;
  const w = n > 8 ? 34 : 52, a = 1 - openingAt(tl, f);
  return (
    <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: BAR, boxSizing: "border-box", padding: "0 40px", display: "flex", alignItems: "center", justifyContent: "space-between", background: "rgba(4,7,12,0.92)", borderBottom: `2px solid ${K.line}`, opacity: a, whiteSpace: "nowrap" }}>
      <div style={{ fontFamily: F.mono, fontWeight: 800, fontSize: 36, color: K.text }}>{tl.brand}{tl.unit ? <span style={{ color: K.dim, fontWeight: 600 }}>{tl.brand ? "  " : ""}{tl.unit}</span> : null}</div>
      <div style={{ display: "flex", alignItems: "center", gap: 26 }}>
        {now >= 0 ? <div style={{ fontFamily: F.sans, fontWeight: 800, fontSize: 36, color: amber }}><span style={{ color: K.dim, fontWeight: 600, marginRight: 16 }}>{now + 1} из {n}</span>{tl.chapters[now]}</div> : null}
        {n > 1 ? <div style={{ display: "flex", gap: 10 }}>{p.map((x, i) => (
          <div key={i} style={{ width: w, height: 18, background: x >= 1 ? K.green : x > 0 ? hexA(amber, 0.35) : "#2f4c69" }}>{x > 0 && x < 1 ? <div style={{ width: `${x * 100}%`, height: 18, background: amber }} /> : null}</div>
        ))}</div> : null}
      </div>
    </div>
  );
};
export const Head: React.FC<{ tl: Timeline }> = ({ tl }) => {
  const f = useCurrentFrame(), a = 1 - openingAt(tl, f);
  return (
    <>
      <div style={{ position: "absolute", left: 0, right: 0, top: 0, height: 236, background: "linear-gradient(rgba(4,8,14,0.95) 85%, rgba(4,8,14,0))" }} />
      <div style={{ position: "absolute", left: 50, width: 980, top: 104, height: 120, display: "flex", alignItems: "center", fontFamily: F.sans, fontWeight: 800, fontSize: 46, lineHeight: 1.18, color: K.text, textWrap: "balance", opacity: a }}>{tl.title}</div>
    </>
  );
};
export const Opening: React.FC<{ tl: Timeline }> = ({ tl }) => {
  const f = useCurrentFrame(), a = openingAt(tl, f), v = tl.format === "9x16", col = colors(tl.look.accent), line = ramp(f, 4, 26, E.inOut);
  if (a <= 0.004) return null;
  return (
    <AbsoluteFill style={{ opacity: a, justifyContent: "center", padding: v ? "0 60px 420px" : "0 120px 130px", boxSizing: "border-box", background: "rgba(4,7,12,0.55)" }}>
      <div style={{ display: "flex", alignItems: "baseline", flexWrap: "wrap", gap: v ? "8px 28px" : "0 36px", fontFamily: F.mono, fontWeight: 800, fontSize: v ? 58 : 60, color: col("amber") }}>{tl.brand}<span style={{ fontWeight: 600, fontSize: v ? 44 : 44, color: K.dim }}>{tl.unit}</span></div>
      <div style={{ width: `${line * 100}%`, height: 6, background: col("amber"), margin: v ? "26px 0 34px" : "22px 0 30px" }} />
      <div style={{ fontFamily: F.sans, fontWeight: 800, fontSize: v ? 104 : 124, lineHeight: 1.08, letterSpacing: "-0.015em", color: K.text, textWrap: "balance" }}>{tl.title}</div>
      {tl.about ? <div style={{ fontFamily: F.sans, fontWeight: 600, fontSize: v ? 50 : 52, lineHeight: 1.25, color: K.dim, marginTop: 26 }}>{tl.about}</div> : null}
    </AbsoluteFill>
  );
};
export const Frame: React.FC<{ tl: Timeline }> = ({ tl }) => <>{tl.format === "9x16" ? <Head tl={tl} /> : <Bar tl={tl} />}<Opening tl={tl} /></>;
