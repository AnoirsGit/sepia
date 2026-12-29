// Запуск редактора Unity без окна: своя группа аргументов, чистый журнал, понятная причина сбоя.
import { spawn, spawnSync } from "node:child_process";
import { createWriteStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { SetupError } from "./project.ts";

export class EditorError extends Error {}

/** Личное в журнале: его показывают в прогоне, а человек перешлёт не глядя. Строки об учётной записи — долой; почта, имя ПК, адреса и домашняя папка — заменить. */
const PRIVATE = /access token|machine id|session id|correlation id|licensed to|LicenseClient-|user ?name|display ?name|serial number|organi[sz]ation|entitlement/i;
/** Ошибки сборки показываем всегда: «Invalid token» — это о коде. */
const BUILD = /error CS\d+|Shader error/i;
const MAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const HOST = os.hostname();
export function scrub(line: string): string | null {
  if (PRIVATE.test(line) && !BUILD.test(line)) return null;
  const x = line.replace(MAIL, "<почта>").replaceAll(os.homedir(), "~").replace(/\b\d{1,3}(\.\d{1,3}){3}\b/g, "<адрес>");
  return HOST.length > 3 ? x.replaceAll(HOST, "<пк>") : x;
}

/** Известные сбои — словами: иначе в прогоне было бы «код 1» и две тысячи строк журнала. */
const KNOWN: [RegExp, string][] = [
  [/No valid Unity Editor license|No ULF license/i, "нет лицензии Unity: войдите в Unity Hub под своей учётной записью на этом ПК"],
  [/another Unity instance is running with this project open|Multiple Unity instances cannot open the same project/i, "проект открыт в другом редакторе: закройте его"],
  [/An error occurred while resolving packages/i, "не поставились пакеты проекта: первому запуску нужна сеть"],
];

const has = (cmd: string) => spawnSync("sh", ["-c", `command -v ${cmd}`]).status === 0;
/** Пакетный режим окон не открывает, но экран X ему нужен. Экрана нет (служба, вход по ssh) — поднимаем виртуальный. */
function screen(): string[] {
  if (process.env.DISPLAY && process.env.UNITY_SCREEN !== "virtual") return [];
  if (!has("kwin_wayland") || !has("dbus-run-session")) throw new SetupError("нет экрана X: задайте DISPLAY (для очереди — воркеру) или поставьте kwin_wayland для виртуального");
  return [fileURLToPath(new URL("./virtual.sh", import.meta.url))];
}

/** Выполнить метод редактора. Весь вывод, кроме личного, — в log; строки съёмки («SEPIA …») — сразу человеку. */
export async function runEditor(editor: string, project: string, method: string, args: string[], log: string, say: (line: string) => void): Promise<void> {
  const [cmd, ...rest] = [...screen(), editor, "-batchmode", "-projectPath", project, "-force-vulkan", "-logFile", "-", "-executeMethod", method, ...args];
  const file = createWriteStream(log), errors: string[] = [];
  let known: string | undefined, told = "";
  const code = await new Promise<number | string>((done, fail) => {
    // Менеджер пакетов Unity написан на Node и на ПК без IPv6 ждёт по две минуты на каждый адрес.
    const p = spawn(cmd!, rest, { stdio: ["ignore", "pipe", "pipe"], env: { NODE_OPTIONS: "--dns-result-order=ipv4first", ...process.env } });
    // Напрямую, без очереди: Ctrl+C не должен оставить редактор на карте. В очереди группу гасит её сторож.
    const stop = (sig: NodeJS.Signals) => { p.kill(sig); setTimeout(() => p.kill("SIGKILL"), 4000).unref(); };      // на мягкий сигнал Unity выходит через десятки секунд
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    const read = (raw: string) => {
      for (const [re, text] of KNOWN) if (re.test(raw)) known ??= text;      // до чистки: строка о лицензии — личная
      const line = scrub(raw);
      if (line === null) return;
      file.write(line + "\n");
      if (line.startsWith("SEPIA ")) { told = line.slice(6); say(told); }
      else if (/error CS\d+|^\S*Exception: |Shader error|out of memory/i.test(line) && !errors.includes(line)) errors.push(line);
    };
    for (const s of [p.stdout, p.stderr]) createInterface({ input: s }).on("line", read);
    p.on("error", (e) => fail(new EditorError(`редактор не запустился: ${e.message}`)));
    // Ждём выхода, а не конца вывода: служба лицензий Unity живёт дольше редактора и держит его трубу открытой.
    p.on("exit", (c, sig) => {
      const end = () => { clearTimeout(late); process.off("SIGINT", stop); process.off("SIGTERM", stop); p.stdout.destroy(); p.stderr.destroy(); done(c ?? sig ?? "нет кода"); };
      const late = setTimeout(end, 2000);
      p.once("close", end);
    });
  });
  await new Promise<void>((r) => file.end(r));
  if (code === 0) return;
  // Код не собрался — это и есть причина, что бы ни говорила рядом служба лицензий.
  throw new EditorError((errors.some((x) => BUILD.test(x)) ? undefined : known) ?? [`редактор вышел с кодом ${code}`, ...errors.slice(0, 5).map((x) => x.slice(0, 300)), `весь журнал: ${path.basename(log)}`].join("\n"));
}
