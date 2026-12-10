// Проверки fakegen.ts (перенесены из курса без изменений поведения). Запуск: node --test test/fakegen.test.ts
import assert from "node:assert/strict";
import { test } from "node:test";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { FakeGen, ProviderRejected, ProviderTimeout } from "../src/providers/fakegen.ts";

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const here = pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "src", "providers", "fakegen.ts")).href;
const child = (dir: string, name: string, body: string) => {
  const f = join(dir, name);
  writeFileSync(f, `import { FakeGen } from ${JSON.stringify(here)};\n${body}\n`);
  return f;
};

test("fakegen: ключи, сбои, отмена, файл состояния", { timeout: 120000 }, () => {
let g = new FakeGen({ secondsPerJob: 0.3, creditsPerJob: 5 });
assert.equal(g.quote({ shot: 1 }).credits, 5); assert.equal(g.totalJobs(), 0);
const a = g.submit({ shot: 1 }, { idempotencyKey: "run1:step1" });
const b = g.submit({ shot: 1 }, { idempotencyKey: "run1:step1" });
assert.deepEqual(a, b); assert.equal(g.totalJobs(), 1, "тот же ключ — та же задача");
assert.equal(g.get(a.job_id).status, "running");
sleep(350);
const r = g.get(a.job_id); assert.equal(r.status, "completed"); assert.equal(r.charged_credits, 5); assert.ok(r.result_url);
assert.equal(g.findByKey("run1:step1")?.status, "completed"); assert.equal(g.findByKey("нет"), null);
assert.throws(() => g.get("выдуманный"));

// ответ потерялся ПОСЛЕ приёма: задача есть, наивный повтор с новым ключом создаёт вторую
g = new FakeGen({ secondsPerJob: 0.2, faults: { timeout_after_accept: 1 } });
assert.throws(() => g.submit({}, { idempotencyKey: "k1" }), ProviderTimeout);
assert.equal(g.totalJobs(), 1); assert.notEqual(g.findByKey("k1"), null);
g.submit({}, { idempotencyKey: "k2" }); assert.equal(g.totalJobs(), 2); // дубль
const g2 = new FakeGen({ secondsPerJob: 0.2, faults: { timeout_after_accept: 1 } });
assert.throws(() => g2.submit({}, { idempotencyKey: "k1" }), ProviderTimeout);
g2.submit({}, { idempotencyKey: "k1" }); assert.equal(g2.totalJobs(), 1); // тот же ключ — дубля нет
sleep(250); assert.equal(g.totalCharged(), 10); assert.equal(g2.totalCharged(), 5);

// ответ потерялся ДО приёма: задачи нет
g = new FakeGen({ faults: { timeout_before_accept: 1 } });
assert.throws(() => g.submit({}, { idempotencyKey: "k1" }), ProviderTimeout);
assert.equal(g.totalJobs(), 0); assert.equal(g.findByKey("k1"), null);

// отказ, nsfw, сбой
g = new FakeGen({ secondsPerJob: 0.1, faults: { reject: 1, nsfw: 1 } });
assert.throws(() => g.submit({}, { idempotencyKey: "k0" }), ProviderRejected);
let j = g.submit({}, { idempotencyKey: "k1" }).job_id; sleep(120);
assert.deepEqual(g.get(j), { job_id: j, status: "nsfw", charged_credits: 0 });
g = new FakeGen({ secondsPerJob: 0.1, faults: { fail: 1 } });
j = g.submit({}, { idempotencyKey: "k1" }).job_id; sleep(120); assert.equal(g.get(j).status, "failed");

// отмена: оплачено время до отмены, повторная отмена ничего не меняет, готовую не отменить
g = new FakeGen({ secondsPerJob: 1.0, creditsPerJob: 10 });
j = g.submit({}, { idempotencyKey: "k1" }).job_id; sleep(310);
const c = g.cancel(j); assert.equal(c.status, "cancelled"); assert.equal(c.charged_credits, 4);
assert.deepEqual(g.cancel(j), c); assert.equal(g.totalCharged(), 4);
g = new FakeGen({ secondsPerJob: 0.1 }); j = g.submit({}, { idempotencyKey: "k1" }).job_id; sleep(120);
assert.equal(g.cancel(j).status, "completed");
console.log("fakegen.ts: поведение в памяти совпадает с fakegen.py");

// состояние в файле переживает смерть процесса: ребёнок отправил задачу и убит, родитель её видит
const dir = mkdtempSync(join(tmpdir(), "fakegen-"));
const path = join(dir, "fakegen.db");
let out = spawnSync(process.execPath, [child(dir, "lost.ts", `const g = new FakeGen({ secondsPerJob: 0.2, path: ${JSON.stringify(path)}, faults: { timeout_after_accept: 1 } });\ng.submit({}, { idempotencyKey: "run1:1" });`)], { encoding: "utf8" });
assert.match(out.stderr, /ProviderTimeout/); // ребёнок получил потерянный ответ
g = new FakeGen({ secondsPerJob: 0.2, path, faults: { timeout_after_accept: 5 } }); // файл уже есть: сбои не перезаряжаются
assert.equal(g.totalJobs(), 1); assert.notEqual(g.findByKey("run1:1"), null);
g.submit({}, { idempotencyKey: "run1:1" }); assert.equal(g.totalJobs(), 1);
const kid = spawn(process.execPath, [child(dir, "hang.ts", `const g = new FakeGen({ secondsPerJob: 0.2, path: ${JSON.stringify(path)} });\ng.submit({}, { idempotencyKey: "run1:2" });\nsetTimeout(() => {}, 30000);`)]);
sleep(900); kid.kill("SIGKILL");
assert.equal(g.totalJobs(), 2); assert.equal(g.findByKey("run1:2")?.status, "completed");
sleep(250); assert.equal(g.totalCharged(), 10);
console.log("fakegen.ts: файл состояния переживает kill -9");

// файловый режим: сбой, который бросает исключение, гаснет после срабатывания; arm заряжает на лету
const path2 = join(dir, "fakegen2.db");
g = new FakeGen({ secondsPerJob: 0.1, path: path2, faults: { timeout_before_accept: 1, reject: 1 } });
assert.throws(() => g.submit({}, { idempotencyKey: "k1" }), ProviderRejected);
assert.throws(() => g.submit({}, { idempotencyKey: "k1" }), ProviderTimeout);
assert.equal(g.totalJobs(), 0);
assert.ok(g.submit({}, { idempotencyKey: "k1" }).job_id); assert.equal(g.totalJobs(), 1); // третий раз — принято
g.arm("timeout_after_accept", 1);
assert.throws(() => g.submit({}, { idempotencyKey: "k2" }), ProviderTimeout);
assert.equal(g.totalJobs(), 2); g.submit({}, { idempotencyKey: "k2" }); assert.equal(g.totalJobs(), 2);
console.log("fakegen.ts: сбои гаснут в файловом режиме, arm работает");

// процесс, убитый посреди работы с провайдером, не портит файл
const path3 = join(dir, "fakegen3.db");
new FakeGen({ secondsPerJob: 0.05, path: path3 });
const hammer = child(dir, "hammer.ts", `const g = new FakeGen({ secondsPerJob: 0.05, path: ${JSON.stringify(path3)} });\nfor (let i = 0; ; i++) { const id = g.submit({}, { idempotencyKey: "k" + (i % 7) }).job_id; g.get(id); g.findByKey("k0"); g.totalCharged(); }`);
for (let n = 0; n < 40; n++) {
  const k = spawn(process.execPath, [hammer], { stdio: "ignore" });
  sleep(120 + Math.floor(Math.random() * 120)); k.kill("SIGKILL"); sleep(15);
  assert.ok(new FakeGen({ secondsPerJob: 0.05, path: path3 }).totalJobs() >= 0); // файл читается
}
assert.ok(new FakeGen({ secondsPerJob: 0.05, path: path3 }).totalJobs() <= 7);
console.log("fakegen.ts: 40 убийств посреди записи — файл состояния ни разу не испорчен");

});

test("fakegen: текстовый выход — готовая задача отдаёт текст, идущая и отменённая — нет", () => {
  const answer = '{"pass": true, "score": 8, "reasons": ["чисто"]}';
  const g = new FakeGen({ secondsPerJob: 0.1, text: answer });
  const a = g.submit({ rubric: "artifacts" }, { idempotencyKey: "judge:1" });
  assert.equal(g.get(a.job_id).result_text, undefined, "пока идёт — текста нет");
  const c = g.submit({}, { idempotencyKey: "judge:2" });
  assert.equal(g.cancel(c.job_id).result_text, undefined, "отменённая — без текста");
  sleep(150);
  const done = g.get(a.job_id);
  assert.equal(done.status, "completed");
  assert.equal(done.result_text, answer);
  assert.equal(done.result_url, undefined, "текстовый выход — без файла");
  // Без text — как раньше: файл по ссылке, текста нет.
  const f = new FakeGen({ secondsPerJob: 0.05 });
  const j = f.submit({}, { idempotencyKey: "k" });
  sleep(80);
  assert.ok(f.get(j.job_id).result_url); assert.equal(f.get(j.job_id).result_text, undefined);
});
