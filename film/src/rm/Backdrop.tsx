// Фон сцены. Он всегда чуть движется: стоящий кадр читается как зависшее видео. Движение считается от кадра всего ролика,
// поэтому на склейке не прыгает. Свои фоны — из папки ролика: петля кадров или картинка.
import React from "react";
import { AbsoluteFill, Img, staticFile } from "remotion";
import { rnd } from "./anim.ts";
import { hexA, K } from "./look.ts";
import { useS } from "./scene.tsx";

const Shade: React.FC<{ dim: number }> = ({ dim }) => (
  <><AbsoluteFill style={{ background: `rgba(4,8,14,${dim})` }} /><AbsoluteFill style={{ background: "radial-gradient(ellipse at center, transparent 50%, rgba(0,0,0,0.45) 100%)" }} /></>
);
const Grid: React.FC = () => {
  const { af, W, H } = useS(), k = 90, d = (af * 0.35) % k, x = W / 2 + Math.sin(af / 170) * W * 0.32, y = H * 0.4 + Math.cos(af / 230) * H * 0.2;
  return (
    <AbsoluteFill style={{ background: `radial-gradient(circle at ${x}px ${y}px, #10283f 0%, #081420 45%, ${K.bg} 100%)` }}>
      <AbsoluteFill style={{ backgroundImage: `linear-gradient(${K.grid} 2px, transparent 2px), linear-gradient(90deg, ${K.grid} 2px, transparent 2px)`, backgroundSize: `${k}px ${k}px`, backgroundPosition: `${d}px ${d}px`, opacity: 0.75 }} />
    </AbsoluteFill>
  );
};
/** Дорожки: блоки идут справа налево, каждая дорожка со своей скоростью. */
const Lanes: React.FC = () => {
  const { af, W, H, v } = useS(), n = v ? 13 : 8, h = H / n;
  return (
    <AbsoluteFill style={{ background: `linear-gradient(#0a1a2a, ${K.bg})` }}>
      {Array.from({ length: n }, (_, i) => {
        const speed = 0.7 + rnd(i) * 1.3, wide = 260 + rnd(i + 40) * 300, count = Math.ceil(W / wide) + 2, shift = (af * speed + rnd(i + 9) * 900) % wide;
        return <div key={i} style={{ position: "absolute", left: 0, top: i * h, width: W, height: h, borderBottom: `2px solid ${K.grid}` }}>
          {Array.from({ length: count }, (_, k) => <div key={k} style={{ position: "absolute", left: k * wide - shift, top: h * 0.28, width: wide * (0.3 + 0.35 * rnd(i * 7 + 3)), height: h * 0.44, background: hexA("#3a86bb", 0.16 + 0.2 * rnd(i * 5 + 1)) }} />)}
        </div>;
      })}
    </AbsoluteFill>
  );
};
const Plain: React.FC = () => {
  const { af, W, H } = useS();
  return <AbsoluteFill style={{ background: `radial-gradient(circle at ${W * (0.5 + 0.3 * Math.sin(af / 200))}px ${H * 0.35}px, #12293f, ${K.bg} 70%)` }} />;
};
/** Петля из `media/<имя>/f_00000.jpg…`: число кадров приходит в шкале. */
const Loop: React.FC<{ name: string }> = ({ name }) => {
  const { af, tl, v } = useS(), n = tl.loops[name];
  if (!n) throw new Error(`фон «${name}»: в media/${name} нет кадров f_00000.jpg`);
  return <Img src={staticFile(`media/${name}/f_${String(af % n).padStart(5, "0")}.jpg`)} style={{ position: "absolute", width: "100%", height: "100%", objectFit: "cover", objectPosition: v ? "54% 50%" : "50% 50%" }} />;
};
const Still: React.FC<{ src: string }> = ({ src }) => {
  const { af } = useS();
  return <Img src={staticFile(`media/${src}`)} style={{ position: "absolute", width: "100%", height: "100%", objectFit: "cover", transform: `scale(${1.06 + 0.04 * Math.sin(af / 240)})` }} />;
};
export const Backdrop: React.FC<{ name?: string; dim?: number }> = ({ name, dim }) => {
  const { scene } = useS(), id = name ?? scene.background;
  const own = id.startsWith("loop:") ? <Loop name={id.slice(5)} /> : id.startsWith("image:") ? <Still src={id.slice(6)} /> : null;
  return <AbsoluteFill style={{ background: K.bg, overflow: "hidden" }}>{own ?? (id === "lanes" ? <Lanes /> : id === "plain" ? <Plain /> : <Grid />)}<Shade dim={dim ?? (own ? 0.42 : 0.12)} /></AbsoluteFill>;
};
