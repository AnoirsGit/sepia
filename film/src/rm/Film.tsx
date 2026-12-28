// Ролик целиком: сцены подряд по шкале, поверх — рамка и субтитры. Свои кадры и своя рамка — из папки ролика.
import React from "react";
import { AbsoluteFill, Sequence } from "remotion";
import * as own from "@film/scenes";
import type { Timeline } from "../timeline.ts";
import { Frame } from "./Frame.tsx";
import { K } from "./look.ts";
import { BeatScene, CardScene, ClipScene } from "./scenes.tsx";
import { SceneBox } from "./scene.tsx";
import { Subs } from "./Subs.tsx";

const project = own as { scenes?: Record<string, React.FC>; Frame?: React.FC<{ tl: Timeline }> };
export const Film: React.FC<Timeline> = (tl) => {
  const Outer = project.Frame ?? Frame;
  return (
    <AbsoluteFill style={{ background: K.bg, fontVariantLigatures: "none", fontFeatureSettings: '"calt" 0, "liga" 0' }}>
      {tl.scenes.map((scene, index) => {
        const from = Math.round(scene.start * tl.fps), frames = Math.max(1, Math.round(scene.end * tl.fps) - from);
        const Comp = scene.kind === "component" ? project.scenes?.[scene.component!] : scene.kind === "clip" ? ClipScene : scene.kind === "card" ? CardScene : BeatScene;
        if (!Comp) throw new Error(`сцена ${scene.id}: в scenes/index.tsx нет кадра «${scene.component}»`);
        return (
          <Sequence key={scene.id} name={scene.id} from={from} durationInFrames={frames}>
            <SceneBox ctx={{ scene, index, count: tl.scenes.length, fps: tl.fps, frames, tl, abs0: from }}><AbsoluteFill><Comp /></AbsoluteFill></SceneBox>
          </Sequence>
        );
      })}
      {tl.look.frame ? <Outer tl={tl} /> : null}
      <Subs tl={tl} />
    </AbsoluteFill>
  );
};
