// Кирпичи кадра: текст, поле, ступень, плашка. Из них собраны все детали описания и могут собираться свои кадры.
import React, { useLayoutEffect, useRef } from "react";
import { AbsoluteFill, continueRender, delayRender } from "remotion";
import type { Tone } from "../film.ts";
import { clamp } from "./anim.ts";
import { colors, F, fontsReady, glow, K, SIZE, type Rect } from "./look.ts";
import { useS } from "./scene.tsx";

export const useLook = () => { const { v, tl } = useS(); return { z: v ? SIZE.v : SIZE.h, col: colors(tl.look.accent) }; };

export const T: React.FC<{ s: number; c?: string; w?: number; m?: boolean; o?: number; children?: React.ReactNode; style?: React.CSSProperties }> = ({ s, c = K.text, w = 700, m, o = 1, children, style }) => (
  <div style={{ fontFamily: m ? F.mono : F.sans, fontWeight: w, fontSize: s, lineHeight: 1.22, color: c, opacity: clamp(o), whiteSpace: m ? "pre" : undefined, ...style }}>{children}</div>
);
export const Step: React.FC<{ a: number; children?: React.ReactNode }> = ({ a, children }) => (a > 0.004 ? <AbsoluteFill style={{ opacity: clamp(a) }}>{children}</AbsoluteFill> : null);

/** Рабочее поле кадра: выше субтитров, ниже верхней полосы. */
export const area = (v: boolean): Rect => (v ? [30, 240, 1020, 930] : [60, 104, 1800, 764]);
export const Panel: React.FC<{ r: Rect; title?: string; right?: React.ReactNode; a?: number; children?: React.ReactNode }> = ({ r, title, right, a = 1, children }) => {
  const { v } = useS(), [x, y, w, h] = r, head = title ? (v ? 72 : 56) : 0;
  if (a <= 0.004) return null;
  return (
    <div style={{ position: "absolute", left: x, top: y, width: w, height: h, boxSizing: "border-box", background: K.panel, border: `2px solid ${K.line}`, boxShadow: "0 18px 60px rgba(0,0,0,0.5)", opacity: clamp(a) }}>
      {title ? (
        <div style={{ height: head, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "space-between", padding: "0 28px", borderBottom: `2px solid ${K.line}`, fontFamily: F.sans, fontWeight: 700, fontSize: v ? 40 : 30, color: K.dim, whiteSpace: "nowrap", overflow: "hidden" }}>
          <span>{title}</span><span>{right}</span>
        </div>
      ) : null}
      <div style={{ position: "absolute", left: 0, right: 0, top: head, bottom: 0 }}>{children}</div>
    </div>
  );
};

const SCALES = [1.4, 1.32, 1.24, 1.16, 1.08, 1, 0.93, 0.86, 0.8, 0.74, 0.68, 0.62, 0.56, 0.5, 0.44, 0.38];
/** Содержимое ступени: по центру поля и самым крупным масштабом, при котором оно влезает. Место занимают сразу все детали,
 *  поэтому мерить хватает одного раза — когда буквы уже своей ширины, — и по ходу речи ничего не прыгает. */
export const Fit: React.FC<{ children: React.ReactNode; gap: number; pad: number }> = ({ children, gap, pad }) => {
  const box = useRef<HTMLDivElement>(null), body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const wait = delayRender("масштаб ступени");
    void fontsReady.then(() => {
      const b = box.current, c = body.current;
      if (b && c) {
        const W = b.clientWidth - pad * 2, H = b.clientHeight - pad * 1.4;
        for (const k of SCALES) {
          c.style.width = `${W / k}px`; c.style.transform = `scale(${k})`;
          if (c.scrollHeight * k <= H && c.scrollWidth * k <= W + 2) break;
        }
      }
      continueRender(wait);
    });
  }, [pad]);
  return (
    <div ref={box} style={{ position: "absolute", inset: 0, display: "flex", alignItems: "center", justifyContent: "center", overflow: "hidden" }}>
      <div ref={body} style={{ flex: "none", display: "flex", flexDirection: "column", alignItems: "center", gap }}>{children}</div>
    </div>
  );
};

export const Plaque: React.FC<{ c?: string; a?: number; children: React.ReactNode }> = ({ c = K.amber, a = 1, children }) => (
  <div style={{ border: `5px solid ${c}`, background: "rgba(7,15,25,0.95)", boxShadow: glow(c, 26), padding: "26px 44px", textAlign: "center", opacity: clamp(a) }}>{children}</div>
);
export const Pill: React.FC<{ s: number; c?: string; solid?: boolean; o?: number; children: React.ReactNode; style?: React.CSSProperties }> = ({ s, c = K.amber, solid, o = 1, children, style }) => (
  <span style={{ display: "inline-block", fontFamily: F.sans, fontWeight: 800, fontSize: s, lineHeight: 1.15, padding: `${s * 0.26}px ${s * 0.55}px`, color: solid ? K.bg : c, background: solid ? c : "rgba(7,15,25,0.92)", border: `3px solid ${c}`, whiteSpace: "nowrap", opacity: clamp(o), ...style }}>{children}</span>
);
export const Mark: React.FC<{ size: number; ok: boolean; o?: number }> = ({ size, ok, o = 1 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" style={{ flex: "none", opacity: clamp(o) }}>
    <path d={ok ? "M4 12.5 L10 18 L20 6" : "M5 5 L19 19 M19 5 L5 19"} stroke={ok ? K.green : K.red} strokeWidth={3.4} strokeLinecap="round" strokeLinejoin="round" fill="none" />
  </svg>
);
/** Деталь на своём слове: проявляется и чуть поднимается; until — гаснет, место остаётся за ней. */
export const Show: React.FC<{ at?: number; until?: number; from: number; children: React.ReactNode; style?: React.CSSProperties }> = ({ at, until, from, children, style }) => {
  const { on } = useS(), a = on(at ?? from, 9) * (until === undefined ? 1 : 1 - on(until, 6));
  return <div style={{ opacity: a, transform: `translateY(${(1 - on(at ?? from, 9)) * 14}px)`, ...style }}>{children}</div>;
};
export type { Tone };
