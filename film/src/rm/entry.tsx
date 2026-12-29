// Точка входа Remotion: одна композиция, размер и длина — из шкалы.
import { Composition, registerRoot } from "remotion";
import type { Timeline } from "../timeline.ts";
import { Film } from "./Film.tsx";

const empty: Timeline = {
  fps: 30, total: 1, format: "16x9", title: "", brand: "", unit: "", about: "", chapters: [], scenes: [], subs: [], loops: {},
  look: { subs: true, subsSize: 100, subsColor: "#ffd700", subsWords: 0, subsFont: "", lufs: -14, accent: "", opening: true, frame: true },
};
registerRoot(() => (
  <Composition
    id="Film" component={Film} durationInFrames={30} fps={30} width={1920} height={1080} defaultProps={empty}
    calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, Math.round(props.total * props.fps)), fps: props.fps, width: props.format === "9x16" ? 1080 : 1920, height: props.format === "9x16" ? 1920 : 1080 })}
  />
));
