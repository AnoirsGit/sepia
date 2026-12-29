// Живая съёмка настоящим редактором: занимает видеокарту на минуты, поэтому только по просьбе — UNITY_LIVE=1 и UNITY_EDITOR.
// Мимо очереди карту берут под общим замком: UNITY_LIVE=1 flock ~/.cache/gpu.lock npm test -w unity
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const skip = process.env.UNITY_LIVE !== "1" ? "живая съёмка — только с UNITY_LIVE=1" : !process.env.UNITY_EDITOR && "не задан UNITY_EDITOR";
test("кадр, снятый отдельно, тот же, что снятый подряд", { skip, timeout: 1_800_000 }, () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "sepia-unity-live-")), cli = path.resolve(import.meta.dirname, "../src/cli.ts");
  try {
    const hash = (frames: string) => {
      const scene = path.join(dir, `${frames}.json`), out = path.join(dir, frames);
      writeFileSync(scene, JSON.stringify({ unity: 1, shot: "Cube", frames }));
      const r = spawnSync(process.execPath, [cli, "render", "--scene", scene, "--out", out, "--draft", "--keep"], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
      return createHash("md5").update(readFileSync(path.join(out, "frames/f00035.png"))).digest("hex");
    };
    assert.equal(hash("0-59"), hash("35-37"));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
