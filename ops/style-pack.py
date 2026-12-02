#!/usr/bin/env python3
"""Одна картинка → несколько стилей подряд через граф pipelines/style-edit (Qwen-Image-Edit 2511).

Стили ставятся в очередь ComfyUI по одному: модель остаётся загруженной, видеопамяти хватает (восемь веток
в одном графе на 16 ГБ не влезают — проверено 02.12). В конце — лист-сравнение с подписями.

    python3 ops/style-pack.py КАРТИНКА.png ПАПКА [--styles photo,anime,oil]
"""
import argparse, json, os, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
GRAPH = os.path.join(HERE, "..", "pipelines", "style-edit", "workflow.api.json")
RUN = os.path.expanduser("~/.claude/skills/local-ai/scripts/comfy_run.py")
KEEP = " Keep exactly the same composition, pose, body proportions, facial expression, clothing and background layout."
# Для сильной перерисовки «сохрани всё точно» глушит стиль (замер 02.12: масло и 3D почти не менялись) — держим только сцену.
LOOSE = " Keep the same scene, pose and outfit, but fully change the rendering style."
REAL = "qwen/anything2real_2601_A_final_patched.safetensors"
ANIME = "qwen/Qwen-Image-Edit-2511-Anime-2000.safetensors"
NEG_ART = "blurry, deformed, extra fingers, bad anatomy, low quality, watermark, text, signature"
# ключ: (подпись, инструкция, стилевая LoRA, её сила, сила LoRA кожи, негатив)
STYLES = {
    "photo": ("Фото", "Change the picture to a realistic photograph." + KEEP + " Real skin texture, natural light, photographic detail, shot on a full-frame camera.", REAL, 0.8, 0.5,
              "anime, cartoon, illustration, 3d render, cgi, painting, plastic skin, blurry, deformed"),
    "anime": ("Аниме", "Transform into anime." + KEEP + " Clean 2D anime illustration, cel shading, crisp line art.", ANIME, 0.9, 0, NEG_ART),
    "3d": ("3D-мультфильм", "Turn this into a 3D animated cartoon character render, Pixar and Disney style, big expressive eyes, smooth stylized 3D shading, toy-like CGI materials." + LOOSE, REAL, 0, 0, NEG_ART),
    "oil": ("Масло", "Repaint this entirely as a thick impasto oil painting on canvas, loose expressive brush strokes clearly visible everywhere, painterly texture, no photographic detail." + LOOSE, REAL, 0, 0, NEG_ART),
    "watercolor": ("Акварель", "Repaint this as a delicate watercolor painting." + KEEP + " Soft washes, paper texture, gentle bleeding edges.", REAL, 0, 0, NEG_ART),
    "comic": ("Комикс", "Redraw this as a western comic book panel." + KEEP + " Bold ink outlines, halftone shading, flat vivid colors.", REAL, 0, 0, NEG_ART),
    "cyberpunk": ("Киберпанк", "Restyle this into a cyberpunk scene at night." + KEEP + " Neon magenta and cyan lighting, wet reflective surfaces, cinematic film grain.", REAL, 0, 0, NEG_ART),
    "sketch": ("Карандаш", "Redraw this as a detailed graphite pencil sketch on white paper." + KEEP + " Cross-hatching, no color.", REAL, 0, 0, NEG_ART),
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("image"); ap.add_argument("out")
    ap.add_argument("--styles", default=",".join(STYLES)); ap.add_argument("--seed", type=int, default=42)
    a = ap.parse_args()
    os.makedirs(a.out, exist_ok=True)
    base = os.path.splitext(os.path.basename(a.image))[0]
    made = []
    for key in a.styles.split(","):
        label, prompt, lora, ls, skin, neg = STYLES[key]
        t0 = time.time()
        r = subprocess.run([sys.executable, RUN, GRAPH, "--image", f"Input image={a.image}",
                            "--set", f"Style instruction.prompt={prompt}", "--set", f"Negative.prompt={neg}",
                            "--set", f"Style LoRA.lora_name={lora}", "--set", f"Style LoRA.strength_model={ls}",
                            "--set", f"Skin LoRA.strength_model={skin}", "--set", f"KSampler.seed={a.seed}",
                            "--set", f"Save.filename_prefix=style-pack/{base}__{key}", "--out", a.out],
                           capture_output=True, text=True)
        path = next((l.split("  (")[0].strip() for l in r.stdout.splitlines() if l.strip().endswith("images)")), None)
        if r.returncode or not path:
            print(f"{key}: ошибка\n{(r.stderr or r.stdout)[-600:]}", file=sys.stderr); continue
        final = os.path.join(a.out, f"{base}__{key}.png"); os.replace(path, final); made.append((label, final))
        print(f"{label:14s} {time.time() - t0:5.0f} с  {final}", flush=True)
    if made:  # лист-сравнение: оригинал и все стили, по четыре в ряд
        sheet = os.path.join(a.out, f"{base}__лист.jpg")
        items = [("Оригинал", a.image)] + made
        inputs, filt = [], []
        for i, (lab, p) in enumerate(items):
            inputs += ["-i", p]
            # Каждая клетка одного размера: картинка вписана, поля тёмные — иначе склейка падает на разной ширине.
            filt.append(f"[{i}]scale=400:560:force_original_aspect_ratio=decrease,pad=400:560:(ow-iw)/2:(oh-ih)/2:color=0x18181b,drawtext=text='{lab}':x=12:y=12:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.6:boxborderw=6[v{i}]")
        while len(items) % 4: items.append(None); filt.append(f"color=0x18181b:s=400x560:d=1[v{len(items)-1}]")
        rows = [f"{''.join(f'[v{r*4+c}]' for c in range(4))}hstack=4:shortest=1[r{r}]" for r in range(len(items) // 4)]
        stack = f"{''.join(f'[r{r}]' for r in range(len(items)//4))}vstack={len(items)//4}" if len(items) > 4 else "[r0]copy"
        subprocess.run(["ffmpeg", "-v", "error", "-y", *inputs, "-filter_complex", ";".join(filt + rows) + ";" + stack, "-frames:v", "1", sheet])
        print("лист:", sheet)


if __name__ == "__main__":
    main()
