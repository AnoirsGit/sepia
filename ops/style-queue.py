#!/usr/bin/env python3
"""Одна картинка → несколько стилей через очередь sepia и лист сравнения: оригинал и все стили с подписями.

Стили — наборы (presets) пайплайна; прогон один, стиль — шаг, поэтому карту между стилями могут взять другие задачи.
Нужны работающие сервер и воркер sepia; ComfyUI мимо очереди скрипт не зовёт.

    python3 ops/style-queue.py КАРТИНКА.png ПАПКА [--styles anime,oil] [--fast] [--keep "Keep the letters AB readable."]
"""
import argparse, http.client, json, os, subprocess, sys, time, urllib.error, urllib.parse, urllib.request, uuid


def call(base, path, body=None, headers=None, tries=1):
    """tries > 1 — для чтения: сервер перезапускают, а прогон на карте идёт дальше."""
    data = body if isinstance(body, bytes) or body is None else json.dumps(body).encode()
    ctype = "application/octet-stream" if isinstance(body, bytes) else "application/json"
    req = urllib.request.Request(base + path, data, {**({"Content-Type": ctype} if data is not None else {}), **(headers or {})})
    for left in range(tries - 1, -1, -1):
        try:
            with urllib.request.urlopen(req, timeout=120) as r:
                return r.read()
        except urllib.error.HTTPError as e:
            if e.code < 500 or not left:
                sys.exit(f"sepia: HTTP {e.code} {path}: {e.read().decode(errors='replace')[:800]}")
        except (OSError, http.client.HTTPException) as e:
            if not left:
                sys.exit(f"sepia не отвечает на {base} ({e}): нужны сервер и воркер (README, «Запуск»)")
        time.sleep(2)


def sheet(items, path, cell=560, gap=12, cap=52):
    """Клетки одного размера, подпись под картинкой. Последний ряд может быть неполным."""
    cols = 2 if len(items) == 4 else min(3, len(items))
    args, filt = [], []
    for i, (label, file) in enumerate(items):
        args += ["-i", os.path.abspath(file)]  # иначе «a:b.png» ffmpeg примет за протокол
        filt.append(f"[{i}:v]scale={cell}:{cell}:force_original_aspect_ratio=decrease,pad={cell}:{cell}:(ow-iw)/2:(oh-ih)/2:color=0x18181b,"
                    f"pad={cell + gap}:{cell + cap}:{gap // 2}:0:color=0x18181b,setsar=1,format=rgb24,"
                    f"drawtext=text='{label}':x=(w-tw)/2:y={cell}+({cap}-th)/2:fontsize=28:fontcolor=white[v{i}]")
    w, h = cell + gap, cell + cap
    layout = "|".join(f"{i % cols * w}_{i // cols * h}" for i in range(len(items)))
    tail = f"{''.join(f'[v{i}]' for i in range(len(items)))}xstack=inputs={len(items)}:layout={layout}:fill=0x18181b"
    subprocess.run(["ffmpeg", "-v", "error", "-y", *args, "-filter_complex", ";".join([*filt, tail]), "-frames:v", "1", "-q:v", "2", path], check=True)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("image"); ap.add_argument("out")
    ap.add_argument("--pipeline", default="qwen21-edit"); ap.add_argument("--fast", action="store_true", help="пайплайн с галочкой «Быстро» (<pipeline>-fast)")
    ap.add_argument("--styles", help="наборы через запятую; без него — все"); ap.add_argument("--keep", help="что сохранить: параметр keep пайплайна")
    ap.add_argument("--seed", type=int, default=42); ap.add_argument("--budget", type=int, default=3600, help="лимит, секунд карты")
    ap.add_argument("--sepia", default=os.environ.get("SEPIA_URL", "http://127.0.0.1:8801"))
    a = ap.parse_args()
    api = a.sepia.rstrip("/") + "/api"
    pid = a.pipeline + ("-fast" if a.fast else "")
    pipe = next((p for p in json.loads(call(api, "/pipelines")) if p["id"] == pid), None) or sys.exit(f"у sepia на {a.sepia} нет пайплайна «{pid}»")
    labels = {p["id"]: p["label"] for p in pipe.get("presets", [])}
    styles = a.styles.split(",") if a.styles else list(labels)
    if bad := [s for s in styles if s not in labels]:
        sys.exit(f"нет таких стилей: {', '.join(bad)}. Есть: {', '.join(labels)}")
    os.makedirs(a.out, exist_ok=True)
    base = os.path.splitext(os.path.basename(a.image))[0]
    with open(a.image, "rb") as f:
        up = json.loads(call(api, "/uploads?name=" + urllib.parse.quote(os.path.basename(a.image)), f.read()))
    up = (up if isinstance(up, list) else up.get("files", [up]))[0]
    seed = next((p["name"] for p in pipe["params"] if p["type"] == "seed"), None)
    params = {**({seed: a.seed} if seed else {}), **({"keep": a.keep} if a.keep else {})}
    one = len(styles) == 1  # сравнение (vary) — от двух значений; один стиль — обычный параметр
    if one:
        params["preset"] = styles[0]
    vary = {} if one else {"vary": {"param": "preset", "values": styles}}
    run = json.loads(call(api, "/runs", {"pipelineId": pid, "params": params, "items": [up["name"]], **vary, "budgetCredits": a.budget},
                          {"Idempotency-Key": str(uuid.uuid4())}))
    rid, told, seen = run["id"], None, set()
    print(f"прогон {rid}: {len(styles)} шт.", flush=True)
    while True:
        r = json.loads(call(api, "/runs/" + rid, tries=60))
        run, steps = r.get("run", r), r.get("steps", [])
        for s in steps:
            s["variant"] = s.get("variant") or styles[0]
            if s["seq"] not in seen and s["status"] in ("succeeded", "failed", "unknown", "cancelled", "skipped"):
                seen.add(s["seq"])
                print(f"{labels.get(s['variant'], s['variant']):14s} {s['status']}  {(s.get('result') or {}).get('gpuSeconds', '—')} с карты  {s.get('error') or ''}", flush=True)
        if run["status"] in ("succeeded", "failed", "cancelled"):
            break
        if run["status"] == "waiting_approval":
            sys.exit(f"прогон {rid} дороже лимита --budget {a.budget}: согласие — в интерфейсе sepia")
        if run.get("reason") and run["reason"] != told:
            told = run["reason"]; print("жду:", told, flush=True)
        time.sleep(2)
    done = [("Оригинал", a.image)]
    for s in steps:
        if s["status"] == "succeeded" and s.get("result"):
            file = os.path.join(a.out, f"{base}__{s['variant']}{'__fast' if a.fast else ''}.png")
            with open(file, "wb") as f:
                f.write(call(a.sepia.rstrip("/"), s["result"]["url"], tries=60))
            done.append((labels.get(s["variant"], s["variant"]), file))
    if len(done) > 1:
        path = os.path.join(a.out, f"{base}__лист{'__fast' if a.fast else ''}.jpg")
        sheet(done, path); print("лист:", path)
    sys.exit(0 if len(done) == len(styles) + 1 else 1)


if __name__ == "__main__":
    main()
