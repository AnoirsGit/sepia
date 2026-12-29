// Где лежат проекты Unity и чем их открывать. Как наборы у film: проект кладёт папкой владелец компьютера, а описание зовёт его по
// имени — код сцен по сети не приходит.
import { accessSync, constants, existsSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PROJECT_ID, SceneError } from "./scene.ts";

/** Редактор не настроен: виновато не описание. */
export class SetupError extends Error {}

const own = fileURLToPath(new URL("../projects", import.meta.url));
/** Папки с проектами: UNITY_PROJECTS (через «:») или ~/.config/sepia/unity; проект из репозитория виден всегда. */
export const projectRoots = (): string[] => [...(process.env.UNITY_PROJECTS || path.join(os.homedir(), ".config/sepia/unity")).split(path.delimiter).filter(Boolean), own];
/** Проект для съёмки — тот, в котором лежит наша папка Assets/Sepia. */
const ready = (dir: string) => existsSync(path.join(dir, "Assets/Sepia/Shot.cs"));

export const listProjects = (): string[] => [...new Set(projectRoots().filter((r) => existsSync(r)).flatMap((r) => readdirSync(r).filter((x) => PROJECT_ID.test(x) && ready(path.join(r, x)))))].sort();
export function findProject(id: string): string {
  const dir = projectRoots().map((r) => path.join(r, id)).find((d) => PROJECT_ID.test(id) && ready(d));
  if (!dir) throw new SceneError([`«project»: проекта «${id}» на этом ПК нет; есть: ${listProjects().join(", ") || "ни одного"}`]);
  return dir;
}

/** Путь к редактору — только из настройки: у каждого он свой, а угадать значит снять не той версией. */
export function findEditor(): string {
  const file = process.env.UNITY_EDITOR;
  if (!file) throw new SetupError("не задан UNITY_EDITOR — путь к редактору, например ~/Unity/Hub/Editor/<версия>/Editor/Unity; для очереди его задают воркеру");
  const full = file.startsWith("~/") ? path.join(os.homedir(), file.slice(2)) : file;
  try { accessSync(full, constants.X_OK); } catch { throw new SetupError(`UNITY_EDITOR: ${file} — нет такого файла или его нельзя запустить`); }
  return full;
}
