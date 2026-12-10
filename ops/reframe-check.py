#!/usr/bin/env python3
"""Автопроверка результата пайплайна reframe (смена кадра): три вопроса, ответ «годится / нет» с числами.

    python3 ops/reframe-check.py ВХОД.png РЕЗУЛЬТАТ.png --aspect 9:16 [--anchor center] [--json]
    python3 ops/reframe-check.py --selftest          # синтетика: хорошее продолжение проходит, плохие падают

1. Исходная область не изменилась: вырезка результата против входа, SSIM >= 0.97. Полоса перехода у дорисованных
   краёв (растушёвка ImagePadForOutpaint) в сравнение не входит: там модель вправе слегка переписать пиксели.
2. Шов: разрыв яркости поперёк границы маски против среднего градиента внутри исходной области, отношение <= 1.5.
   Хороший шов не заметнее обычной детали картинки; жёсткий край — в разы заметнее.
3. Новая область — не плоская заливка: стандартное отклонение яркости на каждой дорисованной стороне >= 3 из 255.

Нужны системный python3 с numpy и ffmpeg; картинки читаются и масштабируются через ffmpeg (Pillow не нужен).
Формула полей — та же, что в shared/reframe.ts (`padFor`); тест сервера сверяет обе.
Код выхода: 0 — все три проверки пройдены, 1 — нет, 2 — не удалось прочитать.
"""
import argparse, json, math, os, subprocess, sys, tempfile

import numpy as np

ASPECTS = ("9:16", "1:1", "4:5", "16:9")
ANCHORS = ("center", "top", "bottom", "left", "right")
SSIM_MIN = 0.97
SEAM_MAX = 1.5
FLAT_STD_MIN = 3.0
GRAD_FLOOR = 0.5  # из 255: у почти плоской исходной картинки внутренний градиент ~0, делить на него нельзя


def up16(n):
    return -(-n // 16) * 16


def pad_for(w, h, aspect, anchor):
    """Та же формула, что `padFor` в shared/reframe.ts: поля и размер холста, оба кратны 16."""
    if aspect not in ASPECTS:
        raise ValueError(f"неизвестная пропорция «{aspect}»")
    if anchor not in ANCHORS:
        raise ValueError(f"неизвестный якорь «{anchor}»")
    if w < 1 or h < 1:
        raise ValueError(f"размер картинки {w}×{h} не годится")
    aw, ah = (int(x) for x in aspect.split(":"))
    r = aw / ah
    if w / h < r:
        height = up16(h)
        width = max(up16(js_round(height * r)), up16(w))
    else:
        width = up16(w)
        height = max(up16(js_round(width / r)), up16(h))
    ex, ey = width - w, height - h
    left = 0 if anchor == "left" else ex if anchor == "right" else ex // 2
    top = 0 if anchor == "top" else ey if anchor == "bottom" else ey // 2
    return dict(left=left, top=top, right=ex - left, bottom=ey - top, width=width, height=height)


def js_round(x):
    """Math.round из JavaScript (половинки вверх), а не банковское округление Python."""
    return math.floor(x + 0.5)


# ---------- картинки через ffmpeg ----------

def probe(path):
    out = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height",
                          "-of", "csv=p=0:s=x", path], capture_output=True, text=True, stdin=subprocess.DEVNULL)
    if out.returncode or "x" not in out.stdout:
        raise OSError(f"ffprobe не прочитал {path}: {out.stderr.strip()[:200]}")
    w, h = out.stdout.strip().split("x")[:2]
    return int(w), int(h)


def load(path, size=None):
    """Картинка как float32 [h, w, 3] в 0..255; size=(w, h) — предварительно масштабировать (lanczos)."""
    w, h = probe(path)
    vf = ["-vf", f"scale={size[0]}:{size[1]}:flags=lanczos"] if size and size != (w, h) else []
    out = subprocess.run(["ffmpeg", "-v", "error", "-i", path, *vf, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         capture_output=True, stdin=subprocess.DEVNULL)
    ow, oh = size if size else (w, h)
    if out.returncode or len(out.stdout) != ow * oh * 3:
        raise OSError(f"ffmpeg не прочитал {path}: {out.stderr.decode(errors='replace').strip()[:200]}")
    return np.frombuffer(out.stdout, np.uint8).reshape(oh, ow, 3).astype(np.float32)


def save_png(path, arr):
    a = np.clip(np.rint(arr), 0, 255).astype(np.uint8)
    h, w = a.shape[:2]
    r = subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-i", "-", path],
                       input=a.tobytes(), capture_output=True)
    if r.returncode:
        raise OSError(f"ffmpeg не записал {path}: {r.stderr.decode(errors='replace')[:200]}")


def luma(a):
    return a @ np.array([0.299, 0.587, 0.114], np.float32)


# ---------- метрики ----------

def box_mean(a, k):
    """Среднее по окну k×k (режим valid) через интегральное изображение."""
    s = np.pad(a.astype(np.float64), ((1, 0), (1, 0))).cumsum(0).cumsum(1)
    return (s[k:, k:] - s[:-k, k:] - s[k:, :-k] + s[:-k, :-k]) / (k * k)


def ssim(a, b, k=7):
    """Средний SSIM двух серых картинок 0..255, окно k×k без весов; меньше окна — сравнение невозможно."""
    if min(a.shape) < k:
        raise ValueError(f"область {a.shape[1]}×{a.shape[0]} меньше окна SSIM {k}×{k}")
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ma, mb = box_mean(a, k), box_mean(b, k)
    va = box_mean(a * a, k) - ma * ma
    vb = box_mean(b * b, k) - mb * mb
    cov = box_mean(a * b, k) - ma * mb
    return float(np.mean(((2 * ma * mb + c1) * (2 * cov + c2)) / ((ma * ma + mb * mb + c1) * (va + vb + c2))))


def check(src, out, aspect, anchor, feather=24):
    """src, out — float32 [h, w, 3]. Возвращает словарь метрик и вердиктов."""
    h, w = src.shape[:2]
    pad = pad_for(w, h, aspect, anchor)
    oh, ow = out.shape[:2]
    sx, sy = ow / pad["width"], oh / pad["height"]
    res = {"pad": pad, "out": [ow, oh], "scale": [round(sx, 4), round(sy, 4)], "fail": []}
    # Пропорция результата должна быть пропорцией холста: иначе модель вернула другой кадр.
    if abs(sx / sy - 1) > 0.03:
        res["fail"].append(f"размер результата {ow}×{oh} не пропорционален холсту {pad['width']}×{pad['height']}")
        return res
    x0, y0 = js_round(pad["left"] * sx), js_round(pad["top"] * sy)
    x1, y1 = js_round((pad["left"] + w) * sx), js_round((pad["top"] + h) * sy)
    crop = out[y0:y1, x0:x1]
    ref = np.array(src) if (x1 - x0, y1 - y0) == (w, h) else None
    if ref is None:
        # входная картинка — к масштабу результата; для этого сохраняем во временный файл и берём ffmpeg (lanczos, как в графе)
        with tempfile.TemporaryDirectory(dir=os.path.expanduser("~/.cache/sepia-reframe")) as d:
            p = os.path.join(d, "s.png")
            save_png(p, src)
            ref = load(p, (x1 - x0, y1 - y0))
    # 1. исходная область: без полосы растушёвки у дорисованных краёв
    mx, my = math.ceil(feather * sx) + 2, math.ceil(feather * sy) + 2
    ml = mx if pad["left"] else 0
    mr = mx if pad["right"] else 0
    mt = my if pad["top"] else 0
    mb = my if pad["bottom"] else 0
    ch, cw = crop.shape[:2]
    inner = (slice(mt, ch - mb), slice(ml, cw - mr))
    res["ssim"] = round(ssim(luma(ref)[inner], luma(crop)[inner]), 4)
    if res["ssim"] < SSIM_MIN:
        res["fail"].append(f"исходная область изменилась: SSIM {res['ssim']} < {SSIM_MIN}")
    # 2. шов: на каждой дорисованной стороне — разрыв поперёк границы против среднего градиента внутри
    lo = luma(out)
    cl = lo[y0:y1, x0:x1]
    gx = np.abs(np.diff(cl[mt:ch - mb, :], axis=1)).mean() if cw > 1 else 0.0  # градиент поперёк вертикальных границ
    gy = np.abs(np.diff(cl[:, ml:cw - mr], axis=0)).mean() if ch > 1 else 0.0
    seams = {}
    if pad["top"]:
        seams["top"] = np.abs(lo[y0, x0:x1] - lo[y0 - 1, x0:x1]).mean() / max(gy, GRAD_FLOOR)
    if pad["bottom"]:
        seams["bottom"] = np.abs(lo[y1, x0:x1] - lo[y1 - 1, x0:x1]).mean() / max(gy, GRAD_FLOOR)
    if pad["left"]:
        seams["left"] = np.abs(lo[y0:y1, x0] - lo[y0:y1, x0 - 1]).mean() / max(gx, GRAD_FLOOR)
    if pad["right"]:
        seams["right"] = np.abs(lo[y0:y1, x1] - lo[y0:y1, x1 - 1]).mean() / max(gx, GRAD_FLOOR)
    res["seam"] = {k: round(float(v), 3) for k, v in seams.items()}
    res["seam_max"] = round(max(res["seam"].values(), default=0.0), 3)
    if res["seam_max"] > SEAM_MAX:
        res["fail"].append(f"шов заметен: разрыв в {res['seam_max']} раза больше обычного градиента (допустимо {SEAM_MAX})")
    # 3. новая область не плоская: отклонение яркости на каждой стороне
    strips = {"top": lo[:y0, :], "bottom": lo[y1:, :], "left": lo[y0:y1, :x0], "right": lo[y0:y1, x1:]}
    res["new_std"] = {k: round(float(v.std()), 2) for k, v in strips.items() if v.size and pad[k]}
    for k, v in res["new_std"].items():
        if v < FLAT_STD_MIN:
            res["fail"].append(f"новая область «{k}» — плоская заливка: отклонение {v} < {FLAT_STD_MIN}")
    return res


# ---------- самопроверка на синтетике ----------

def synth_source(w, h):
    """Картинка с деталями и крупными пятнами: гладкие волны + плотные штрихи, детерминированно."""
    y, x = np.mgrid[0:h, 0:w].astype(np.float32)
    base = 110 + 50 * np.sin(x / 23.0) * np.cos(y / 31.0) + 35 * np.sin((x + y) / 11.0)
    rng = np.random.default_rng(7)
    noise = rng.normal(0, 6, (h, w)).astype(np.float32)
    img = np.stack([base + noise, base * 0.9 + 20 + noise, 255 - base * 0.8 + noise], -1)
    return np.clip(img, 0, 255).astype(np.float32)


def blur(a, k):
    kern = np.ones(k, np.float32) / k
    for ax in (0, 1):
        a = np.apply_along_axis(lambda v: np.convolve(np.pad(v, k // 2, mode="edge"), kern, "valid"), ax, a)
    return a


def canvas_good(src, pad):
    """Хорошее продолжение: зеркало краёв, размытое только вне исходной области."""
    h, w = src.shape[:2]
    big = np.pad(src, ((pad["top"], pad["bottom"]), (pad["left"], pad["right"]), (0, 0)), mode="reflect")
    soft = blur(big, 9)
    out = soft.copy()
    out[pad["top"]:pad["top"] + h, pad["left"]:pad["left"] + w] = src
    return out


def selftest():
    root = os.path.expanduser("~/.cache/sepia-reframe")
    os.makedirs(root, exist_ok=True)
    w, h = 320, 176
    src = synth_source(w, h)
    pad = pad_for(w, h, "9:16", "center")
    good = canvas_good(src, pad)
    hard = good.copy()  # жёсткий край: дорисовано чужое, резкое
    rng = np.random.default_rng(3)
    fresh = np.repeat(rng.integers(0, 256, (pad["height"], 1, 1)), pad["width"], 1).astype(np.float32).repeat(3, 2)
    mask = np.ones(hard.shape[:2], bool)
    mask[pad["top"]:pad["top"] + h, pad["left"]:pad["left"] + w] = False
    hard[mask] = fresh[mask]
    shifted = good.copy()  # оригинал сдвинут на 7 пикселей
    shifted[pad["top"]:pad["top"] + h, pad["left"]:pad["left"] + w] = np.roll(src, 7, axis=1)
    flat = good.copy()
    flat[mask] = 128.0
    cases = [("хорошее продолжение", good, True), ("жёсткий край", hard, False), ("сдвинутый оригинал", shifted, False), ("плоская заливка", flat, False)]
    bad = 0
    with tempfile.TemporaryDirectory(dir=root) as d:
        sp = os.path.join(d, "src.png")
        save_png(sp, src)
        for name, arr, want_ok in cases:
            op = os.path.join(d, "out.png")
            save_png(op, arr)
            r = check(load(sp), load(op), "9:16", "center")
            ok = not r["fail"]
            mark = "ok " if ok == want_ok else "ОШИБКА"
            bad += ok != want_ok
            print(f"{mark} {name}: ssim={r.get('ssim')} шов={r.get('seam_max')} std={r.get('new_std')} {'проходит' if ok else 'падает: ' + '; '.join(r['fail'])}")
    return 1 if bad else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("src", nargs="?")
    ap.add_argument("out", nargs="?")
    ap.add_argument("--aspect", choices=ASPECTS)
    ap.add_argument("--anchor", choices=ANCHORS, default="center")
    ap.add_argument("--feather", type=int, default=24, help="растушёвка ноды Pad canvas, пиксели входа")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--selftest", action="store_true")
    ap.add_argument("--pad-grid", action="store_true", help="служебное: из stdin список [w,h,aspect,anchor], в stdout поля (сверка с TypeScript)")
    a = ap.parse_args()
    if a.selftest:
        return selftest()
    if a.pad_grid:
        print(json.dumps([pad_for(*row) for row in json.load(sys.stdin)]))
        return 0
    if not (a.src and a.out and a.aspect):
        ap.error("нужны ВХОД, РЕЗУЛЬТАТ и --aspect")
    try:
        r = check(load(a.src), load(a.out), a.aspect, a.anchor, a.feather)
    except (OSError, ValueError) as e:
        print(f"не удалось проверить: {e}", file=sys.stderr)
        return 2
    if a.json:
        print(json.dumps(r, ensure_ascii=False))
    else:
        print(f"SSIM исходной области {r.get('ssim')} (>= {SSIM_MIN}); шов {r.get('seam_max')} (<= {SEAM_MAX}); отклонение новой области {r.get('new_std')} (>= {FLAT_STD_MIN})")
        print("годится" if not r["fail"] else "НЕ годится:\n  " + "\n  ".join(r["fail"]))
    return 1 if r["fail"] else 0


if __name__ == "__main__":
    sys.exit(main())
