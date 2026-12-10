// fakegen.ts — подставной провайдер генераций, вариант для Node и TypeScript.
//
// Ничего не генерирует и денег не берёт, но ведёт себя как настоящий: задача идёт несколько секунд,
// стоит кредитов, а ответ может потеряться. Сбои включаются по заказу: new FakeGen({ faults: { имя: сколько раз } }).
// С path: "fakegen.db" состояние лежит в файле SQLite и переживает смерть твоего процесса — как настоящий
// провайдер, которому всё равно, что у тебя упало. Длительность и цена задачи в файл не пишутся: все процессы,
// открывшие один файл, должны создавать FakeGen с одними и теми же secondsPerJob и creditsPerJob (и text).
// Шаг 13а sepia: с text: "…" провайдер текстовый — готовая задача отдаёт result_text вместо ссылки на файл,
// как модель-судья, которая отвечает словами, а не картинкой.
// Зависимостей нет. Node 24 запускает файл как есть: node твой-файл.ts
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

/** Ответ не пришёл. Принял ли провайдер задачу — неизвестно. */
export class ProviderTimeout extends Error {}

/** Провайдер ответил отказом: задача не создана, деньги не списаны. */
export class ProviderRejected extends Error {}

export type JobView = {
  job_id: string;
  status: "running" | "completed" | "failed" | "nsfw" | "cancelled";
  charged_credits: number;
  result_url?: string;
  result_text?: string; // текстовый выход (opts.text): есть только у готовой задачи
};

type Row = { job_id: string; started: number; cancelled_after: number | null; bad: string | null };

export class FakeGen {
  secondsPerJob: number; // сколько «генерируется» одна задача
  creditsPerJob: number; // сколько стоит готовая задача
  text: string | undefined; // что отвечает текстовый провайдер; undefined — провайдер отдаёт файл
  private db: DatabaseSync;

  constructor(opts: { secondsPerJob?: number; creditsPerJob?: number; faults?: Record<string, number>; path?: string; text?: string } = {}) {
    this.secondsPerJob = opts.secondsPerJob ?? 2;
    this.creditsPerJob = opts.creditsPerJob ?? 5;
    this.text = opts.text;
    this.db = new DatabaseSync(opts.path ?? ":memory:"); // без path состояние живёт в памяти процесса
    this.db.exec("PRAGMA busy_timeout = 10000"); // пишет другой процесс — подождать, а не упасть
    this.tx(() => {
      this.db.exec(`CREATE TABLE IF NOT EXISTS jobs (job_id TEXT PRIMARY KEY, key TEXT UNIQUE, started REAL, cancelled_after REAL, bad TEXT);
                    CREATE TABLE IF NOT EXISTS faults (name TEXT PRIMARY KEY, times INTEGER);
                    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY)`);
      const creator = this.db.prepare("INSERT OR IGNORE INTO meta (k) VALUES ('created')").run().changes === 1;
      if (creator) for (const [name, times] of Object.entries(opts.faults ?? {})) this.setFault(name, times); // сбои заряжает только тот, кто создал файл
    });
  }

  /** Одна запись целиком или никак: процесс, убитый посреди, не оставит половину. */
  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  private setFault(name: string, times: number): void {
    this.db.prepare("INSERT INTO faults (name, times) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET times = excluded.times").run(name, times);
  }

  /** Сработать ли сбою сейчас. Каждый сбой срабатывает заданное число раз. */
  private fault(name: string): boolean {
    return this.db.prepare("UPDATE faults SET times = times - 1 WHERE name = ? AND times > 0").run(name).changes === 1;
  }

  private row(jobId: string): Row {
    const r = this.db.prepare("SELECT job_id, started, cancelled_after, bad FROM jobs WHERE job_id = ?").get(jobId) as Row | undefined;
    if (!r) throw new Error(`нет такой задачи: ${jobId}`); // выдуманный номер
    return r;
  }

  /** Состояние задачи: running, completed, failed, nsfw или cancelled — и сколько за неё списано. */
  private view(r: Row): JobView {
    if (r.cancelled_after !== null) { // отменили: оплачено время до отмены
      const share = Math.min(r.cancelled_after / this.secondsPerJob, 1);
      return { job_id: r.job_id, status: "cancelled", charged_credits: Math.ceil(share * this.creditsPerJob) };
    }
    if (Date.now() / 1000 - r.started < this.secondsPerJob) return { job_id: r.job_id, status: "running", charged_credits: 0 };
    if (r.bad) return { job_id: r.job_id, status: r.bad as "nsfw" | "failed", charged_credits: 0 }; // отклонено или упало: не списано
    if (this.text !== undefined) return { job_id: r.job_id, status: "completed", charged_credits: this.creditsPerJob, result_text: this.text };
    return { job_id: r.job_id, status: "completed", charged_credits: this.creditsPerJob, result_url: `https://fakegen.example/${r.job_id}.mp4` };
  }

  /** Зарядить сбой на лету: он сработает ещё times раз. */
  arm(name: string, times = 1): void {
    this.tx(() => this.setFault(name, times));
  }

  /** Оценить цену. Ничего не создаёт и не списывает. */
  quote(_params: unknown): { quote_id: string; credits: number } {
    return { quote_id: randomUUID(), credits: this.creditsPerJob };
  }

  /** Принять задачу. Тот же ключ — та же задача: второй с этим ключом не будет. */
  submit(_params: unknown, opts: { idempotencyKey: string }): { job_id: string } {
    const r = this.tx(() => {
      if (this.fault("reject")) return { refused: "reject" };
      if (this.fault("timeout_before_accept")) return { refused: "timeout" }; // задача НЕ создана
      let job = this.db.prepare("SELECT job_id FROM jobs WHERE key = ?").get(opts.idempotencyKey) as { job_id: string } | undefined;
      if (!job) {
        const bad = this.fault("nsfw") ? "nsfw" : this.fault("fail") ? "failed" : null;
        job = { job_id: randomUUID().replaceAll("-", "") };
        this.db.prepare("INSERT INTO jobs (job_id, key, started, cancelled_after, bad) VALUES (?, ?, ?, NULL, ?)").run(job.job_id, opts.idempotencyKey, Date.now() / 1000, bad);
      }
      return { job_id: job.job_id, lost: this.fault("timeout_after_accept") };
    }); // сработавший сбой записан до того, как вылетит исключение: он гаснет и в файле
    if (r.refused === "reject") throw new ProviderRejected("параметры не прошли проверку");
    if (r.refused === "timeout") throw new ProviderTimeout("ответа нет");
    if (r.lost) throw new ProviderTimeout("ответа нет"); // задача СОЗДАНА, но ответ потерялся
    return { job_id: r.job_id as string };
  }

  /** Состояние задачи по номеру. Выдуманный номер — ошибка. */
  get(jobId: string): JobView {
    return this.view(this.row(jobId));
  }

  /** Найти задачу по ключу. null — провайдер такой задачи не принимал. */
  findByKey(idempotencyKey: string): JobView | null {
    const r = this.db.prepare("SELECT job_id, started, cancelled_after, bad FROM jobs WHERE key = ?").get(idempotencyKey) as Row | undefined;
    return r ? this.view(r) : null;
  }

  /** Остановить задачу. Время, которое она уже шла, остаётся оплаченным. */
  cancel(jobId: string): JobView {
    return this.tx(() => {
      const r = this.row(jobId);
      if (r.cancelled_after === null && this.view(r).status === "running") {
        r.cancelled_after = Date.now() / 1000 - r.started;
        this.db.prepare("UPDATE jobs SET cancelled_after = ? WHERE job_id = ?").run(r.cancelled_after, jobId);
      }
      return this.view(r);
    });
  }

  /** Сколько задач провайдер принял всего — так видно дубли. */
  totalJobs(): number {
    return (this.db.prepare("SELECT count(*) AS n FROM jobs").get() as { n: number }).n;
  }

  /** Сколько кредитов списано за все задачи. */
  totalCharged(): number {
    const rows = this.db.prepare("SELECT job_id, started, cancelled_after, bad FROM jobs").all() as Row[];
    return rows.reduce((sum, r) => sum + this.view(r).charged_credits, 0);
  }
}
