// Свой кадр набора: две дорожки воркеров, двенадцать картинок и полоса аренды. Всё движется от слов диктора — секунд здесь нет.
import React from "react";
import { Backdrop, E, F, K, Panel, Pill, T, area, clamp, mix, useLook, useS } from "@film/kit";

const TOTAL = 12, READY = 8;
/** Якоря — в описании, в «cues» сцены: kill, expired, take, ask, rest, done. */
const Handover: React.FC = () => {
  const { v, on, run, past, f } = useS(), { col } = useLook(), amber = col("amber");
  const r = area(v), w = r[2], pad = v ? 40 : 56, gap = v ? 14 : 16, perRow = v ? 6 : TOTAL;
  const cell = (w - pad * 2 - gap * (perRow - 1)) / perRow, side = v ? cell : 170;
  const killed = on("kill"), taken = on("take"), asked = on("ask"), rest = run("rest", "done");
  const tone = (i: number): string => {
    if (i < READY) return K.green;
    if (i === READY) return past("ask", 10) ? K.green : past("kill") ? K.red : amber;
    return rest * (TOTAL - READY - 1) > i - READY - 0.5 ? K.green : K.line;
  };
  // до падения аренду продлевают — полоса полная; после она тает до слов «срок вышел»; взял другой — снова полная
  const lease = past("take") ? on("take", 12, E.out) : past("kill") ? 1 - run("kill", "expired") : 1;
  const leaseTone = past("take") ? amber : past("expired") ? K.red : past("kill") ? K.dim : amber;
  const lane = (name: string, y: number, alive: number, c0: string, note: string) => (
    <div style={{ position: "absolute", left: pad, right: pad, top: y, display: "flex", alignItems: "center", justifyContent: "space-between", opacity: mix(0.32, 1, alive) }}>
      <div style={{ display: "flex", alignItems: "center", gap: 22 }}>
        <div style={{ width: 26, height: 26, borderRadius: 13, background: c0, opacity: alive > 0.5 ? 0.65 + 0.35 * Math.sin(f / 7) : 1 }} />
        <T s={v ? 54 : 52}>{name}</T>
      </div>
      <T s={v ? 42 : 40} c={K.dim} w={600}>{note}</T>
    </div>
  );
  const cellsY = v ? 170 : 150, rows = Math.ceil(TOTAL / perRow), cellsH = rows * side + (rows - 1) * gap, barY = cellsY + cellsH + (v ? 56 : 60);
  return (
    <>
      <Backdrop name="lanes" />
      <Panel r={r}>
        {lane("Воркер А", v ? 50 : 44, 1 - killed, past("kill") ? K.red : K.green, past("kill") ? "процесс убит" : "считает")}
        <div style={{ position: "absolute", left: pad, top: cellsY, width: w - pad * 2, display: "flex", flexWrap: "wrap", gap }}>
          {Array.from({ length: TOTAL }, (_, i) => {
            const here = clamp((f - i * 1.5) / 10), k = tone(i), hot = i === READY && (past("ask") ? 1 - on("ask", 30) : 1);
            return (
              <div key={i} style={{ width: cell, height: side, boxSizing: "border-box", display: "flex", alignItems: "center", justifyContent: "center", border: `4px solid ${k}`, background: k === K.line ? "transparent" : `${k}26`, opacity: here, transform: `scale(${hot ? 1 + 0.05 * Math.sin(f / 6) : 1})` }}>
                <span style={{ fontFamily: F.mono, fontWeight: 700, fontSize: v ? 62 : 64, color: k === K.line ? K.dim : k }}>{i + 1}</span>
              </div>
            );
          })}
        </div>
        <div style={{ position: "absolute", left: pad, top: barY, width: w - pad * 2 }}>
          <T s={v ? 44 : 42} c={leaseTone} w={700}>{past("take") ? "аренда: Воркер Б" : past("expired") ? "аренда: срок вышел" : "аренда: Воркер А"}</T>
          <div style={{ marginTop: 14, height: 34, border: `2px solid ${K.line}` }}><div style={{ height: "100%", width: `${lease * 100}%`, background: leaseTone }} /></div>
        </div>
        {lane("Воркер Б", barY + (v ? 170 : 160), taken, past("take") ? K.green : K.dim, past("done") ? "готово" : past("rest") ? "считает остальное" : past("ask") ? "спросил про девятую" : past("take") ? "взял прогон" : "ждёт")}
        <div style={{ position: "absolute", left: 0, right: 0, bottom: v ? 36 : 30, textAlign: "center" }}>
          <Pill s={v ? 42 : 48} c={past("done") ? K.green : amber} o={past("done") ? on("done") : asked * (1 - on("rest"))}>{past("done") ? "12 картинок, 12 задач, 0 дублей" : v ? "спрашивает по номеру задачи" : "не шлёт второй раз, а спрашивает по номеру"}</Pill>
        </div>
      </Panel>
    </>
  );
};
export const scenes = { Handover };
