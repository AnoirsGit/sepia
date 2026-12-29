// Детали описания: у каждой свой вид и одно правило — появиться на своём слове. from — начало ступени, для деталей без «at».
import React from "react";
import { Img, staticFile } from "remotion";
import type { Item } from "../film.ts";
import { E, ramp } from "./anim.ts";
import { paint } from "./code.ts";
import { F, glow, hexA, K } from "./look.ts";
import { Mark, Pill, Plaque, Show, T, useLook } from "./parts.tsx";
import { useS } from "./scene.tsx";

type P<K2 extends Item["type"]> = { it: Extract<Item<number>, { type: K2 }>; from: number };

/** Пока речь о строке — яркая; прозвучала следующая — приглушена. */
const useHot = (list: { at?: number }[]) => {
  const { past } = useS();
  let now = -1;
  list.forEach((x, i) => { if (x.at !== undefined && past(x.at)) now = i; });
  return (i: number) => now < 0 || i === now;
};

const Title: React.FC<P<"title">> = ({ it }) => {
  const { z, col } = useLook();
  return <div style={{ textAlign: "center" }}><T s={z.l * 1.2} w={800} c={col(it.tone)} style={{ textWrap: "balance" }}>{it.text}</T>{it.sub ? <T s={z.m} w={600} c={K.dim} style={{ marginTop: 14 }}>{it.sub}</T> : null}</div>;
};
const Text: React.FC<P<"text">> = ({ it }) => {
  const { z, col } = useLook(), s = it.size === "s" ? z.s : it.size === "l" ? z.l : z.m;
  return <T s={s} m={it.mono} w={it.size === "l" ? 800 : 650} c={col(it.tone)} style={{ textAlign: "center", textWrap: "balance" }}>{it.text}</T>;
};
/** Число крупно. count — досчитывается (место сразу под полное число) до своего значения, strike — зачёркнуто на своих словах. */
const Big: React.FC<P<"big"> & { alone: boolean }> = ({ it, from, alone }) => {
  const { z, col } = useLook(), { f, c, on } = useS(), color = col(it.tone), m = /\d[\d\s.,]*\d|\d/.exec(it.text);
  let text = it.text;
  if (it.count && m) {
    const raw = m[0], digits = /[.,](\d{1,2})$/.exec(raw)?.[1]?.length ?? 0, n = Number(raw.replace(/\s/g, "").replace(",", "."));
    const x = (n * ramp(f, c(it.at ?? from), 20, E.out)).toFixed(digits), sep = raw.includes(",") ? "," : ".";
    const [a = "", b] = x.split(".");
    text = it.text.replace(raw, (/\d\s\d{3}/.test(raw) ? a.replace(/\B(?=(\d{3})+$)/g, " ") : a) + (b ? sep + b : ""));
  }
  const cross = it.strike === undefined ? 0 : on(it.strike, 9);
  return (
    <div style={{ textAlign: "center" }}>
      <span style={{ position: "relative", display: "inline-block" }}>
        <T s={z.xl * (alone ? 1.35 : 1)} w={800} m c={color} style={{ lineHeight: 1.08, textShadow: it.tone && it.tone !== "dim" ? glow(color, 26) : undefined, opacity: 1 - cross * 0.45 }}>{it.count ? <span style={{ position: "relative" }}><span style={{ visibility: "hidden" }}>{it.text}</span><span style={{ position: "absolute", right: 0 }}>{text}</span></span> : text}</T>
        {cross > 0 ? <span style={{ position: "absolute", left: "-3%", top: "50%", height: z.xl * 0.08, width: `${cross * 106}%`, background: K.red, transform: "rotate(-5deg)" }} /> : null}
      </span>
      {it.label ? <T s={z.m} w={600} c={K.dim} style={{ marginTop: 10 }}>{it.label}</T> : null}
    </div>
  );
};
const Cards: React.FC<P<"cards">> = ({ it, from }) => {
  const { z, col } = useLook(), { v, on } = useS(), hot = useHot(it.cards), n = it.cards.length;
  return (
    <div style={{ display: "grid", gridTemplateColumns: v ? "1fr" : `repeat(${n}, 1fr)`, gap: v ? 22 : 30, width: "100%" }}>
      {it.cards.map((x, i) => {
        const c = col(x.tone, "amber"), now = hot(i) && x.at !== undefined, mk = x.mark ? on(x.markAt ?? x.at ?? from, 8) : 0, edge = mk > 0.5 ? (x.mark === "ok" ? K.green : K.red) : now ? c : K.line;
        return (
          <Show key={i} at={x.at} from={from} style={{ position: "relative", border: `4px solid ${edge}`, background: K.solid, boxShadow: now || mk > 0.5 ? glow(edge, 20) : "none", padding: v ? "22px 34px" : "30px 34px 36px", display: v ? "flex" : "block", alignItems: "center", justifyContent: "space-between", gap: 24 }}>
            <T s={z.s * 1.1} w={700} c={K.dim}>{x.title}</T>
            <div style={{ textAlign: v ? "right" : "left", marginTop: v ? 0 : 18 }}>
              {x.value ? <T s={z.l * (n > 3 && !v ? 0.86 : 1.1)} m w={800} c={col(x.tone)} style={{ lineHeight: 1.1 }}>{x.value}</T> : null}
              {x.text ? <T s={x.value ? z.s : z.m * 0.92} w={650} c={x.value ? K.dim : K.text} style={{ marginTop: x.value ? 8 : 0 }}>{x.text}</T> : null}
            </div>
            {mk > 0 ? <div style={{ position: "absolute", right: -20, top: -20, background: K.bg, border: `4px solid ${edge}`, borderRadius: 60, width: 62, height: 62, display: "flex", alignItems: "center", justifyContent: "center", opacity: mk }}><Mark size={38} ok={x.mark === "ok"} /></div> : null}
          </Show>
        );
      })}
    </div>
  );
};
const Rows: React.FC<P<"rows">> = ({ it, from }) => {
  const { z, col } = useLook(), { v } = useS(), hot = useHot(it.rows), n = it.rows.length, s = z.m * (n > 6 ? 0.8 : n > 4 ? 0.9 : 1.06);
  return (
    <div style={{ width: "100%" }}>
      {it.rows.map((x, i) => (
        <Show key={i} at={x.at} from={from}>
          <div style={{ display: "flex", alignItems: "baseline", gap: 30, padding: `${s * 0.3}px 0`, borderBottom: i < n - 1 ? `2px solid ${K.grid}` : "none", opacity: hot(i) ? 1 : 0.55 }}>
            <T s={s} w={700} c={x.value ? K.text : col(x.tone)} style={{ flex: "none", maxWidth: v ? "62%" : "56%" }}>{x.label}</T>
            {x.note ? <T s={s * 0.68} w={550} c={K.dim} style={{ flex: 1 }}>{x.note}</T> : null}
            {x.value ? <T s={s} m w={800} c={col(x.tone)} style={{ marginLeft: "auto", whiteSpace: "nowrap" }}>{x.value}</T> : null}
          </div>
        </Show>
      ))}
    </div>
  );
};
const List: React.FC<P<"list">> = ({ it, from }) => {
  const { z, col } = useLook(), hot = useHot(it.items), n = it.items.length, s = z.m * (n > 5 ? 0.86 : 1.06);
  return (
    <div style={{ maxWidth: "100%" }}>
      {it.items.map((x, i) => (
        <Show key={i} at={x.at} from={from}>
          <div style={{ display: "flex", alignItems: "baseline", gap: s * 0.6, margin: `${s * 0.34}px 0`, opacity: hot(i) ? 1 : 0.55 }}>
            <span style={{ flex: "none", minWidth: s * 0.7, fontFamily: F.mono, fontWeight: 800, fontSize: s, color: col(x.tone, "amber") }}>{it.numbered ? i + 1 : <span style={{ display: "inline-block", width: s * 0.36, height: s * 0.36, background: col(x.tone, "amber"), verticalAlign: "middle" }} />}</span>
            <T s={s} w={650} c={col(x.tone)}>{x.text}</T>
          </div>
        </Show>
      ))}
    </div>
  );
};
/** Длинная строка кода — на два ряда по пробелу, как мягкий перенос в редакторе: номер только у первого ряда. */
const wrap = (line: string, max: number): string[] => {
  const out: string[] = [], pad = " ".repeat(Math.min(12, /^ */.exec(line)![0].length + 4));
  let rest = line;
  while (rest.length > max) { const k = rest.lastIndexOf(" ", max); if (k <= pad.length) break; out.push(rest.slice(0, k)); rest = pad + rest.slice(k + 1); }
  return [...out, rest];
};
/** Код: кегль считается от самой длинной строки и числа строк, поэтому край кадра ничего не режет. */
const Code: React.FC<P<"code">> = ({ it, from }) => {
  const { v, past } = useS(), W = v ? 940 : 1660, H = v ? 700 : 540, most = v ? 38 : 92;
  const rows = it.text.replace(/\n$/, "").split("\n").flatMap((line, i) => wrap(line, most).map((t, k) => ({ t, n: i + 1, first: k === 0 })));
  const long = Math.max(12, ...rows.map((x) => x.t.length)), s = Math.min(v ? 44 : 50, (W - 40) / ((long + 3.6) * 0.602), H / (rows.length * 1.42));
  let now: number[] = [];
  for (const h of it.hot ?? []) if (past(h.at ?? from)) now = h.lines;
  return (
    <div style={{ width: "100%", background: "#0d1117", border: `2px solid ${K.line}`, boxSizing: "border-box" }}>
      {it.file ? <div style={{ padding: "12px 24px", background: "#010409", borderBottom: `2px solid ${K.line}`, fontFamily: F.mono, fontWeight: 700, fontSize: v ? 36 : 30, color: K.text }}>{it.file}</div> : null}
      <div style={{ padding: "20px 0", fontFamily: F.mono, fontWeight: 600, fontSize: s, lineHeight: 1.42, whiteSpace: "pre" }}>
        {rows.map((row, i) => {
          const hot = now.includes(row.n);
          return (
            <div key={i} style={{ display: "flex", opacity: now.length && !hot ? 0.38 : 1, background: hot ? hexA(K.amber, 0.14) : "transparent", boxShadow: hot ? `inset 8px 0 0 ${K.amber}` : "none" }}>
              <span style={{ width: s * 1.9, flex: "none", textAlign: "right", paddingRight: s * 0.7, boxSizing: "border-box", color: K.mute, fontWeight: 400 }}>{row.first ? row.n : ""}</span>
              <span>{paint(row.t, it.lang).map((t, k) => <span key={k} style={{ color: t.c }}>{t.t}</span>)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
};
const PlaqueItem: React.FC<P<"plaque">> = ({ it }) => {
  const { z, col } = useLook(), c = col(it.tone, "amber");
  return <Plaque c={c}><T s={z.l} w={800} c={it.tone === "text" ? K.text : c} style={{ textWrap: "balance" }}>{it.text}</T>{it.sub ? <T s={z.s * 1.1} w={600} c={K.dim} style={{ marginTop: 10 }}>{it.sub}</T> : null}</Plaque>;
};
const Chips: React.FC<P<"chips">> = ({ it, from }) => {
  const { z, col } = useLook();
  return <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "center", gap: 22 }}>{it.chips.map((x, i) => <Show key={i} at={x.at} from={from}><Pill s={z.m * 0.92} c={col(x.tone, "dim")}>{x.text}</Pill></Show>)}</div>;
};
/** Путь: узлы по порядку, стрелка дорисовывается вместе со следующим узлом. */
const Flow: React.FC<P<"flow">> = ({ it, from }) => {
  const { z, col } = useLook(), { v, on } = useS(), hot = useHot(it.nodes), n = it.nodes.length, s = z.m * (n > 4 && !v ? 0.78 : 0.96);
  return (
    <div style={{ display: "flex", flexDirection: v ? "column" : "row", alignItems: "center", justifyContent: "center", width: "100%" }}>
      {it.nodes.map((x, i) => {
        const c = col(x.tone, "dim"), a = on(x.at ?? from, 9), now = hot(i) && x.at !== undefined, edge = x.tone ? c : now ? K.amber : K.line;
        return (
          <React.Fragment key={i}>
            {i ? <div style={{ flex: "none", width: v ? 6 : 74, height: v ? 44 : 6, position: "relative", opacity: a }}>
              <div style={{ position: "absolute", left: 0, top: 0, width: v ? 6 : `${a * 100}%`, height: v ? `${a * 100}%` : 6, background: K.dim }} />
              <div style={{ position: "absolute", right: v ? -8 : -2, bottom: v ? -2 : -8, width: 0, height: 0, border: "11px solid transparent", [v ? "borderTopColor" : "borderLeftColor"]: K.dim, [v ? "borderBottom" : "borderRight"]: "none" }} />
            </div> : null}
            <Show at={x.at} from={from}><div style={{ border: `4px solid ${edge}`, background: K.solid, boxShadow: now ? glow(edge, 22) : "none", padding: v ? "18px 40px" : "30px 34px", minWidth: v ? 520 : 0, textAlign: "center" }}><T s={s} w={750} c={x.tone ? c : K.text} style={{ textWrap: "balance" }}>{x.text}</T></div></Show>
          </React.Fragment>
        );
      })}
    </div>
  );
};
const Picture: React.FC<P<"image">> = ({ it }) => {
  const { v } = useS(), { z } = useLook();
  return <div style={{ textAlign: "center" }}><Img src={staticFile(`media/${it.src}`)} style={{ width: v ? 940 : 1640, height: v ? 700 : 540, objectFit: "contain" }} />{it.caption ? <T s={z.s} w={600} c={K.dim} style={{ marginTop: 12 }}>{it.caption}</T> : null}</div>;
};

const WIDE = new Set<Item["type"]>(["cards", "rows", "code", "flow"]);
export const ItemView: React.FC<{ it: Item<number>; from: number; alone: boolean }> = ({ it, from, alone }) => {
  const body = (() => {
    switch (it.type) {
      case "title": return <Title it={it} from={from} />;
      case "text": return <Text it={it} from={from} />;
      case "big": return <Big it={it} from={from} alone={alone} />;
      case "cards": return <Cards it={it} from={from} />;
      case "rows": return <Rows it={it} from={from} />;
      case "list": return <List it={it} from={from} />;
      case "code": return <Code it={it} from={from} />;
      case "plaque": return <PlaqueItem it={it} from={from} />;
      case "chips": return <Chips it={it} from={from} />;
      case "flow": return <Flow it={it} from={from} />;
      case "image": return <Picture it={it} from={from} />;
    }
  })();
  return <Show at={it.at} until={it.until} from={from} style={{ width: WIDE.has(it.type) ? "100%" : undefined, maxWidth: "100%" }}>{body}</Show>;
};
