#!/usr/bin/env node
// Подделка редактора Unity: те же аргументы, кадры рисует ffmpeg. Ведёт себя по имени сцены.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2), arg = (n: string) => { const i = args.indexOf(`-${n}`); return i < 0 ? undefined : args[i + 1]; };
const out = arg("out")!, shot = arg("shot")!, size = arg("size")!, [first, last] = (arg("frames") ?? "0-14").split("-").map(Number) as [number, number];
console.log("Licensed to someone@example.com");
console.log("Пакеты: письмо на owner@example.com");
mkdirSync(out, { recursive: true });
writeFileSync(path.join(out, "../seen.json"), JSON.stringify({ args, values: readFileSync(arg("values")!, "utf8") }));
const report = (over: object) => writeFileSync(path.join(out, "capture.json"), JSON.stringify({ status: "ok", message: "", fps: 30, first, last, ...over }));
if (shot === "License") { console.log("No valid Unity Editor license found. Please activate your license."); process.exit(1); }
if (shot === "Broken") { console.log("Assets/Shots/Broken.cs(3,5): error CS1002: ; expected"); process.exit(1); }
if (shot === "Nope") { report({ status: "error", message: "сцены «Nope» нет; есть: Cube" }); process.exit(3); }
const src = shot === "Flat" ? `color=c=gray:s=${size}:r=30` : `testsrc2=s=${size}:r=30,eq=saturation=0.5`;
spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", src, "-frames:v", String(last - first + 1), ...(shot === "Pink" ? ["-vf", "drawbox=w=iw/3:h=ih/3:color=0xff00ff:t=fill"] : []), "-start_number", String(first), path.join(out, "f%05d.png")], { stdio: "inherit" });
if (shot === "Hole") rmSync(path.join(out, `f${String(first + 3).padStart(5, "0")}.png`));
report({});
console.log(`SEPIA кадров ${last - first + 1}`);
