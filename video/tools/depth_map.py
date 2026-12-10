"""Карта глубины картинки для параллакса в ролике: `npm run art -- <урок.md> --depth` зовёт этот скрипт.

    python depth_map.py <картинка.png> <карта.depth.png> [<картинка.png> <карта.depth.png> …]

В красном канале карты — глубина (светлее = ближе), зелёный = 128 (вертикального сдвига нет). Remotion гонит
картинку через SVG feDisplacementMap с этой картой и плавно меняет силу сдвига: ближнее смещается сильнее дальнего,
будто камера проезжает мимо. Сдвиг непрерывный, поэтому фигуры не рвутся на слои (нарезка по порогу глубины режет
людей поперёк: ноги ближе к камере, чем голова). Идея и числа — из lantern/illustrate/depth.py.

Depth-Anything-large на процессоре (~10 с на картинку): видеокарту держит ComfyUI. Веса — только из кэша Hugging
Face (HF_HUB_OFFLINE=1), ничего не качаем. Окружение Python — снаружи репозитория (SEPIA_DEPTH_PYTHON).
"""
from __future__ import annotations

import os
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("CUDA_VISIBLE_DEVICES", "")

import numpy as np  # noqa: E402
from PIL import Image, ImageFilter  # noqa: E402

MODEL = "LiheYoung/depth-anything-large-hf"
BLUR = 9  # размытие глубины (px на 1664 по ширине): мягче края — меньше «резиновых» ореолов при сдвиге


def disp_map(depth: np.ndarray, w: int, h: int) -> Image.Image:
    d = np.asarray(Image.fromarray(depth.astype(np.float32), mode="F").resize((w, h), Image.BICUBIC))
    lo, hi = np.percentile(d, 2), np.percentile(d, 98)
    d = np.clip((d - lo) / max(hi - lo, 1e-6), 0, 1)
    r = Image.fromarray((d * 255).astype(np.uint8), "L").filter(ImageFilter.GaussianBlur(max(2, BLUR * w / 1664)))
    g = Image.new("L", (w, h), 128)
    b = Image.new("L", (w, h), 0)
    return Image.merge("RGB", (r, g, b))


def main() -> None:
    args = sys.argv[1:]
    if not args or len(args) % 2:
        raise SystemExit(__doc__)
    from transformers import pipeline  # тяжёлый импорт — только когда есть работа

    pipe = pipeline("depth-estimation", model=MODEL, device="cpu")
    for src, dst in zip(args[::2], args[1::2]):
        img = Image.open(src).convert("RGB")
        depth = np.asarray(pipe(img)["predicted_depth"]).squeeze()
        disp_map(depth, img.width, img.height).save(dst)
        print(f"  карта глубины: {os.path.basename(dst)}", flush=True)


if __name__ == "__main__":
    main()
