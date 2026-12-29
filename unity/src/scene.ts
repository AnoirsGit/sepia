// Описание съёмки: какая сцена, какого проекта, какие кадры и значения. Приходит из очереди, поэтому пути и ключей редактора в нём
// быть не может: проект — именем, сцена — именем класса, значения — числа и короткие строки.
export class SceneError extends Error {
  problems: string[];
  constructor(problems: string[]) { super(problems.join("\n")); this.problems = problems; }
}
export type Values = Record<string, string | number>;
export type Scene = { project: string; shot: string; frames?: [number, number]; values: Values };
export type Format = "16x9" | "9x16";
export type Quality = "draft" | "final";
export type Look = { width: number; height: number; ss: number; msaa: number; sub: number; crf: number };

export const PROJECT_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/, FIELDS = ["unity", "project", "shot", "frames", "values"];
/** Больше не снимаем за раз: четыре минуты. Длинное делят на сцены — упавшую переснимают одну. */
export const MAX_FRAMES = 7200;

export function parseScene(raw: unknown): Scene {
  const bad: string[] = [], o = raw as Record<string, unknown>;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new SceneError(["описание съёмки — JSON-объект"]);
  if (o.unity !== 1) bad.push("нужно «\"unity\": 1» — версия описания");
  for (const k of Object.keys(o)) if (!FIELDS.includes(k)) bad.push(`лишнее поле «${k}»; есть: ${FIELDS.join(", ")}`);
  const project = o.project ?? "base";
  if (typeof project !== "string" || !PROJECT_ID.test(project)) bad.push("«project» — имя проекта: строчная латиница, цифры, дефис");
  if (typeof o.shot !== "string" || !NAME.test(o.shot)) bad.push("«shot» — имя класса сцены, например \"Cube\"");
  let frames: [number, number] | undefined;
  if (o.frames !== undefined) {
    const m = typeof o.frames === "string" ? /^(\d{1,5})-(\d{1,5})$/.exec(o.frames) : null;
    if (!m || Number(m[2]) < Number(m[1])) bad.push("«frames» — кадры подряд, например \"0-59\"; без поля — вся сцена");
    else frames = [Number(m[1]), Number(m[2])];
    if (frames && frames[1] - frames[0] >= MAX_FRAMES) bad.push(`«frames»: за раз не больше ${MAX_FRAMES} кадров`);
  }
  const values = (o.values ?? {}) as Values;
  if (typeof values !== "object" || values === null || Array.isArray(values)) bad.push("«values» — объект «имя: число или строка»");
  else for (const [k, v] of Object.entries(values)) {
    if (!NAME.test(k)) bad.push(`values: имя «${k}» — латиница, цифры, «_»`);
    if (!(typeof v === "number" && Number.isFinite(v)) && !(typeof v === "string" && v.length <= 500 && !/[\u0000-\u001f\u2028\u2029]/.test(v))) bad.push(`values.${k}: число или строка до 500 знаков без переносов`);
  }
  if (bad.length) throw new SceneError(bad);
  return { project: project as string, shot: o.shot as string, values, ...(frames ? { frames } : {}) };
}

/** Черновик — вчетверо меньше точек и без смаза; чистовой — 1080p, смаз из восьми подкадров. */
export function lookOf(format: Format, quality: Quality): Look {
  const [long, short] = quality === "draft" ? [960, 540] : [1920, 1080], [width, height] = format === "9x16" ? [short, long] : [long, short];
  return quality === "draft" ? { width, height, ss: 2, msaa: 4, sub: 1, crf: 20 } : { width, height, ss: 2, msaa: 8, sub: 8, crf: 16 };
}

/** Значения строками «имя=значение» — так их читает Values.cs. */
export const valuesFile = (v: Values): string => Object.entries(v).map(([k, x]) => `${k}=${x}\n`).join("");
