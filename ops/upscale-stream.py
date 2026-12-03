#!/usr/bin/env python3
"""Апскейл длинного видео потоком: ffmpeg → карта пачками кадров → ffmpeg, звук копируется как есть.

Зачем отдельно от ComfyUI: граф `upscale-video` грузит ролик в память целиком — для получасового 1080p это
больше терабайта. Здесь в памяти одновременно только пачка кадров.

Запуск (из venv ComfyUI, там torch и spandrel):
    ~/Desktop/ComfyUI/venv/bin/python ops/upscale-stream.py ВХОД.mp4 ВЫХОД.mp4 [--width 2560 --height 1440]

Кадр вписывается в width×height с сохранением пропорций. Модель выбирается сама: нужно увеличить не больше
чем вдвое — RealESRGAN x2, больше — x4; лишнее ужимается до цели. Пишется в ВЫХОД.part.mp4 и переименовывается
в конце: оборванный запуск не оставит файл, похожий на готовый.
"""
import argparse
import json
import os
import subprocess
import sys
import time
from fractions import Fraction

import torch
import torch.nn.functional as F
from spandrel import ModelLoader

MODELS = os.path.expanduser("~/Desktop/ComfyUI/models/upscale_models")


def probe(path: str) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
         "stream=width,height,r_frame_rate,nb_frames:format=duration", "-of", "json", path],
        capture_output=True, text=True, check=True).stdout
    j = json.loads(out)
    s = j["streams"][0]
    fps = Fraction(s["r_frame_rate"])
    frames = int(s.get("nb_frames") or 0) or round(float(j["format"]["duration"]) * fps)
    return {"w": s["width"], "h": s["height"], "fps": s["r_frame_rate"], "frames": frames}


def target_size(w: int, h: int, tw: int, th: int) -> tuple[int, int]:
    """Вписать в tw×th, сохранив пропорции; стороны чётные — так требует кодек."""
    k = min(tw / w, th / h)
    return round(w * k / 2) * 2, round(h * k / 2) * 2


def tiled(run, x, s: int, t: int, o: int = 16):
    """Модель по плиткам t×t с перекрытием o: каждая плитка считается с запасом по краям, в холст кладётся без запаса —
    швов нет, а памяти нужно на одну плитку (03.12: UltraSharp/Siax/LSDIR на 1504×1120 целиком упали в 16 ГБ)."""
    n, c, h, w = x.shape
    out = torch.empty((n, c, h * s, w * s), dtype=x.dtype, device=x.device)
    for y0 in range(0, h, t):
        for x0 in range(0, w, t):
            ya, yb, xa, xb = max(y0 - o, 0), min(y0 + t + o, h), max(x0 - o, 0), min(x0 + t + o, w)
            r = run(x[:, :, ya:yb, xa:xb].contiguous(memory_format=torch.channels_last))
            y1, x1 = min(y0 + t, h), min(x0 + t, w)
            out[:, :, y0 * s:y1 * s, x0 * s:x1 * s] = r[:, :, (y0 - ya) * s:(y1 - ya) * s, (x0 - xa) * s:(x1 - xa) * s]
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("src")
    ap.add_argument("dst")
    ap.add_argument("--width", type=int, default=2560)
    ap.add_argument("--height", type=int, default=1440)
    ap.add_argument("--batch", type=int, default=2)
    ap.add_argument("--model", help="файл модели из ComfyUI/models/upscale_models; без него — RealESRGAN x2 или x4 по нужному увеличению")
    ap.add_argument("--no-compile", dest="compile", action="store_false", help="не компилировать граф (быстрее старт, медленнее работа)")
    ap.add_argument("--tile", type=int, default=0, help="резать кадр на плитки N×N (тяжёлые x4-модели вроде UltraSharp на 1080p+ не влезают в 16 ГБ целиком); 0 — кадр целиком")
    ap.add_argument("--crf", type=int, default=18, help="качество libx265: меньше — лучше и крупнее")
    a = ap.parse_args()

    info = probe(a.src)
    w, h = info["w"], info["h"]
    tw, th = target_size(w, h, a.width, a.height)
    if tw <= w and th <= h:
        print(f"пропуск: {w}×{h} уже не меньше цели {a.width}×{a.height}")
        return 0
    scale = max(tw / w, th / h)
    model_name = a.model or ("RealESRGAN_x2plus.pth" if scale <= 2 else "RealESRGAN_x4plus.pth")
    print(f"{os.path.basename(a.src)}: {w}×{h} → {tw}×{th}, {info['frames']} кадров, {info['fps']} к/с, модель {model_name}", flush=True)

    torch.backends.cudnn.benchmark = True  # размер кадра один на весь ролик — подбор свёрток окупается
    model = ModelLoader().load_from_file(os.path.join(MODELS, model_name)).eval().cuda().half()
    # channels_last и компиляция графа: замер 02.12 на RTX 5060 Ti, x2plus на 1080p — 0,73 → 1,00 → 1,39 к/с.
    net = model.model.to(memory_format=torch.channels_last)
    run = torch.compile(net) if a.compile else net

    dec = subprocess.Popen(["ffmpeg", "-v", "error", "-i", a.src, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                           stdout=subprocess.PIPE, bufsize=10**8)
    part = a.dst + ".part.mp4"
    enc = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y",
         "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{tw}x{th}", "-r", info["fps"], "-i", "-",
         "-i", a.src, "-map", "0:v", "-map", "1:a?",
         # Кодирует процессор: hevc_nvenc на этой машине не открывается — драйвер старее, чем ждёт ffmpeg (нужен 610+).
         "-c:v", "libx265", "-preset", "medium", "-crf", str(a.crf), "-pix_fmt", "yuv420p", "-tag:v", "hvc1", "-x265-params", "log-level=error",
         "-c:a", "copy", "-movflags", "+faststart", part],
        stdin=subprocess.PIPE)

    frame_bytes = w * h * 3
    done, t0, last = 0, time.time(), 0.0
    with torch.inference_mode():
        while True:
            buf = dec.stdout.read(frame_bytes * a.batch)
            if not buf:
                break
            n = len(buf) // frame_bytes
            x = torch.frombuffer(bytearray(buf[: n * frame_bytes]), dtype=torch.uint8).view(n, h, w, 3)
            x = x.cuda().permute(0, 3, 1, 2).half().div_(255).contiguous(memory_format=torch.channels_last)
            y = tiled(run, x, model.scale, a.tile) if a.tile else run(x)
            if y.shape[-2:] != (th, tw):
                y = F.interpolate(y.float(), size=(th, tw), mode="bicubic", antialias=True, align_corners=False)
            y = y.clamp_(0, 1).mul_(255).round_().to(torch.uint8).permute(0, 2, 3, 1).contiguous().cpu()
            enc.stdin.write(y.numpy().tobytes())
            done += n
            now = time.time()
            if now - last > 5 or done >= info["frames"]:
                speed = done / (now - t0)
                left = (info["frames"] - done) / speed if speed else 0
                print(f"  {done}/{info['frames']} кадров, {speed:.2f} к/с, осталось ~{left / 60:.1f} мин", flush=True)
                last = now
    enc.stdin.close()
    if enc.wait() != 0 or dec.wait() != 0:
        print("ffmpeg завершился с ошибкой — файл не готов", file=sys.stderr)
        return 1
    os.replace(part, a.dst)
    print(f"готово: {a.dst} за {(time.time() - t0) / 60:.1f} мин", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
