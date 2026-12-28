// Готовые виды сцен: ступени из описания, перебивка с именем главы, клип.
import React from "react";
import { AbsoluteFill, OffthreadVideo, staticFile } from "remotion";
import { ramp } from "./anim.ts";
import { Backdrop } from "./Backdrop.tsx";
import { BAR } from "./Frame.tsx";
import { ItemView } from "./items.tsx";
import { F, K } from "./look.ts";
import { area, Fit, Panel, Step, useLook } from "./parts.tsx";
import { useS } from "./scene.tsx";

const Beats: React.FC<{ short?: boolean }> = ({ short }) => {
  const { scene, step, v } = useS(), [, , w] = area(v), n = scene.beats.length;
  return <>{scene.beats.map((b, i) => (
    <Step key={i} a={step(i ? b.from : null, i < n - 1 ? b.to : null)}>
      <Fit gap={v ? 34 : short ? 22 : 34} pad={v ? 40 : w * 0.035}>
        {b.items.map((it, k) => <ItemView key={k} it={it} from={i ? b.from : scene.opening} alone={b.items.length === 1} />)}
      </Fit>
    </Step>
  ))}</>;
};
export const BeatScene: React.FC = () => {
  const { scene, v, f, fps } = useS();
  const a = scene.opening ? ramp(f, Math.round(scene.opening * fps) - 8, 10) : 1;
  return <><Backdrop /><Panel r={area(v)} title={scene.title || undefined} a={a}><Beats /></Panel></>;
};
/** Перебивка: имя главы крупно; если в описании есть ступени — они под именем. */
export const CardScene: React.FC = () => {
  const { scene, tl, v, f } = useS(), { col } = useLook(), under = scene.beats.length > 0, name = tl.chapters[scene.chapter - 1] ?? "", a = ramp(f, 0, 8);
  const size = Math.min(v ? 150 : under ? 140 : 200, (v ? 960 : 1720) / Math.max(4, name.length * 0.6));
  return (
    <>
      <Backdrop dim={0.35} />
      <div style={{ position: "absolute", left: 0, right: 0, top: v ? (under ? 260 : 560) : under ? 118 : 300, textAlign: "center", fontFamily: F.sans, opacity: a, transform: `translateY(${(1 - a) * 18}px)` }}>
        <div style={{ fontWeight: 700, fontSize: under ? 50 : 62, color: K.dim, lineHeight: 1.2 }}>{scene.chapter} из {tl.chapters.length}</div>
        <div style={{ fontWeight: 800, fontSize: size, color: col("amber"), lineHeight: 1.1, letterSpacing: "-0.015em" }}>{name}</div>
      </div>
      {under ? <div style={{ position: "absolute", ...(v ? { left: 40, top: 520, width: 1000, height: 640 } : { left: 60, top: 370, width: 1800, height: 480 }) }}><Beats short /></div> : null}
    </>
  );
};
/** Готовый клип целиком. Под верхней полосой он чуть мельче, чтобы она не закрыла его подписи. */
export const ClipScene: React.FC = () => {
  const { scene, tl, v } = useS(), under = tl.look.frame && !v;
  return <><Backdrop dim={0.6} /><AbsoluteFill><OffthreadVideo muted src={staticFile(`media/${scene.clip}`)} style={{ position: "absolute", objectFit: "contain", ...(under ? { left: 64, top: BAR, width: 1792, height: 1008 } : { left: 0, top: 0, width: "100%", height: "100%" }) }} /></AbsoluteFill></>;
};
