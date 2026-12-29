// Субтитры в кадре: плашка на своих словах, важное — цветом. Рисуются тем же проходом, что и сцена: отдельного вжигания нет.
import React from "react";
import { useCurrentFrame } from "remotion";
import type { Timeline } from "../timeline.ts";
import { ramp } from "./anim.ts";
import { F, loadSubsFont } from "./look.ts";

export const Subs: React.FC<{ tl: Timeline }> = ({ tl }) => {
  const f = useCurrentFrame(), t = f / tl.fps, v = tl.format === "9x16", own = tl.look.subsFont;
  if (own) void loadSubsFont(`media/${own}`);
  const p = tl.subs.find((x) => t >= x.from - 1e-6 && t < x.to - 1e-6);
  if (!p) return null;
  // размер — в пикселях кадра; у ASS то же число значит высоту всей строки, и буквы там в 1,4 раза мельче
  const base = v ? 78 : 70, s = (base * tl.look.subsSize) / 100, hit = 1.08 - 0.08 * ramp(f, Math.round(p.from * tl.fps), 3);
  return (
    <div style={{ position: "absolute", left: 60, right: 60, bottom: v ? 576 : 92 - (s - base) * 0.3, textAlign: "center", fontFamily: F.subs, fontWeight: 800, fontSize: s, lineHeight: 1.08, color: "#fff", WebkitTextStroke: `${Math.max(6, s * 0.17)}px #141414`, paintOrder: "stroke fill", textShadow: "0 4px 6px rgba(0,0,0,0.55)", transform: `scale(${hit})`, textWrap: "balance" }}>
      {p.words.map((w, i) => <React.Fragment key={i}><span style={w.hl ? { color: tl.look.subsColor } : undefined}>{w.t}</span>{w.tail}{i < p.words.length - 1 ? " " : ""}</React.Fragment>)}
    </div>
  );
};
