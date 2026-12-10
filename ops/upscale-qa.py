#!/usr/bin/env python3
"""Приёмка апскейла видео: вердикт pass/fail с причинами. Шаг 13г: docs/steps/13d-upscale-qa.md.

Запуск:  python3 ops/upscale-qa.py оригинал.mp4 результат.mp4 [--json] [--start 0] [--out-start 0] [--seconds N]

Пять проверок (пороги — константы ниже, меняются флагами):
  1. число кадров и длительность равны (±1 кадр);
  2. склейки (ffmpeg select scene>0.3) совпадают по кадрам (±1), иначе «сдвиг склейки»;
  3. средний цвет сцены в Lab: ΔE76 ≤ 3, иначе «уплыл цвет»;
  4. SSIM и PSNR результата, уменьшенного до размера оригинала, против оригинала — не ниже порогов (ловит выдумку);
  5. мерцание (метрика clip-metrics) не выше порога, резкость не упала (прирост ≥ порога).
Нужны ffmpeg, ffprobe и numpy. Метрики кадров — из ops/clip-metrics.py (frames, sharpness), без копий.
Код выхода: 0 — pass, 1 — fail.
"""
import argparse
import importlib.util
import json
import os
import re
import subprocess
import sys

import numpy as np

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location('clip_metrics', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'clip-metrics.py'))
cm = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(cm)

SCENE_THRESHOLD = 0.3     # порог select scene
CUT_TOLERANCE = 1         # кадров
DELTA_E_MAX = 3.0
SSIM_MIN = 0.90
PSNR_MIN = 28.0
FLICKER_MAX = 3.0         # 0–255, как в clip-metrics
SHARPNESS_GAIN_MIN = 0.8  # резкость результата / оригинала, оба в размере результата
SMALL = (160, 90)         # размер для цвета сцен
METRIC_WIDTH = 960        # потолок ширины для резкости и мерцания: память и время


def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL)


def probe(path):
    r = run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-count_packets', '-show_entries',
             'stream=width,height,r_frame_rate,nb_read_packets,duration', '-of', 'json', path])
    s = json.loads(r.stdout)['streams'][0]
    n, d = map(int, s['r_frame_rate'].split('/'))
    fps = n / d
    frames = int(s['nb_read_packets'])
    duration = float(s['duration']) if s.get('duration') not in (None, 'N/A') else frames / fps
    return {'width': s['width'], 'height': s['height'], 'fps': fps, 'frames': frames, 'duration': duration}


def cuts(path, fps, w=320, h=180):
    """Номера кадров, на которых начинается новая сцена. Оба файла сводятся к одному размеру."""
    r = subprocess.run(['ffmpeg', '-v', 'info', '-i', path, '-an', '-vf',
                        f'scale={w}:{h}:flags=bilinear,select=gt(scene\\,{SCENE_THRESHOLD}),showinfo', '-f', 'null', '-'],
                       capture_output=True, text=True, stdin=subprocess.DEVNULL)
    return sorted({round(float(t) * fps) for t in re.findall(r'pts_time:([0-9.]+)', r.stderr)})


def match_cuts(ref, out, tol=CUT_TOLERANCE):
    """Каждая склейка оригинала должна найтись в результате ±tol, и лишних склеек быть не должно."""
    problems = []
    left = list(out)
    for c in ref:
        near = [o for o in left if abs(o - c) <= tol]
        if near:
            left.remove(min(near, key=lambda o: abs(o - c)))
        else:
            far = min(out, key=lambda o: abs(o - c)) if out else None
            problems.append(f'склейка на кадре {c}: ' + (f'в результате ближайшая на {far}' if far is not None else 'в результате не найдена'))
    for o in left:
        problems.append(f'лишняя склейка в результате на кадре {o}')
    return problems


def rgb_small(path, start, seconds):
    w, h = SMALL
    cmd = ['ffmpeg', '-v', 'error', '-ss', str(start), '-t', str(seconds), '-i', path, '-an', '-vf',
           f'scale={w}:{h}:flags=area', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-']
    raw = subprocess.run(cmd, capture_output=True, check=True, stdin=subprocess.DEVNULL).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w, 3).astype(np.float64) / 255


def to_lab(rgb):
    """sRGB (0–1) → CIE Lab, белая D65."""
    lin = np.where(rgb <= 0.04045, rgb / 12.92, ((rgb + 0.055) / 1.055) ** 2.4)
    m = np.array([[0.4124564, 0.3575761, 0.1804375], [0.2126729, 0.7151522, 0.0721750], [0.0193339, 0.1191920, 0.9503041]])
    xyz = lin @ m.T / np.array([0.95047, 1.0, 1.08883])
    f = np.where(xyz > 216 / 24389, np.cbrt(xyz), (24389 / 27 * xyz + 16) / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], axis=-1)


def scene_ranges(cut_frames, total, margin=2):
    """[начало, конец) каждой сцены; у краёв отступ в margin кадров, если сцена длиннее 2*margin+1."""
    bounds = [0] + [c for c in cut_frames if 0 < c < total] + [total]
    res = []
    for a, b in zip(bounds, bounds[1:]):
        m = margin if b - a > 2 * margin + 1 else 0
        res.append((a, b, a + m, b - m))
    return res


def scene_colors(ref_rgb, out_rgb, ranges):
    n = min(len(ref_rgb), len(out_rgb))
    res = []
    for a, b, lo, hi in ranges:
        lo, hi = min(lo, n - 1), min(hi, n)
        if hi <= lo:
            continue
        lr = to_lab(ref_rgb[lo:hi]).mean(axis=(0, 1, 2))
        lo_ = to_lab(out_rgb[lo:hi]).mean(axis=(0, 1, 2))
        res.append({'frames': [a, b], 'lab_ref': [round(float(x), 1) for x in lr], 'lab_out': [round(float(x), 1) for x in lo_],
                    'delta_e': round(float(np.linalg.norm(lr - lo_)), 2)})
    return res


def ssim_psnr(ref, out, start, out_start, seconds, rw, rh):
    """Результат уменьшается до размера оригинала (bicubic) и сравнивается с оригиналом фильтрами ssim и psnr."""
    g = (f'[0:v]trim=start={out_start}:duration={seconds},setpts=PTS-STARTPTS,scale={rw}:{rh}:flags=bicubic,format=yuv420p,split[a1][a2];'
         f'[1:v]trim=start={start}:duration={seconds},setpts=PTS-STARTPTS,format=yuv420p,split[r1][r2];'
         '[a1][r1]ssim[s];[a2][r2]psnr[p]')
    r = subprocess.run(['ffmpeg', '-v', 'info', '-i', out, '-i', ref, '-filter_complex', g, '-map', '[s]', '-f', 'null', '-',
                        '-map', '[p]', '-f', 'null', '-'], capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL)
    ssim = float(re.search(r'SSIM Y:\S+ \(\S+\) U:\S+ \(\S+\) V:\S+ \(\S+\) All:([0-9.]+)', r.stderr).group(1))
    psnr = float(re.search(r'PSNR y:\S+ u:\S+ v:\S+ average:([0-9.]+|inf)', r.stderr).group(1))
    return ssim, psnr


def check(name, ok, value, limit, why=None):
    return {'name': name, 'ok': bool(ok), 'value': value, 'limit': limit, 'why': why}


def evaluate(ref, out, start=0.0, out_start=0.0, seconds=None, th=None):
    th = {'delta_e': DELTA_E_MAX, 'ssim': SSIM_MIN, 'psnr': PSNR_MIN, 'flicker': FLICKER_MAX, 'sharp': SHARPNESS_GAIN_MIN, **(th or {})}
    pr, po = probe(ref), probe(out)
    if seconds is None:
        seconds = pr['duration'] - start
    checks = []

    d_frames = po['frames'] - pr['frames']
    d_dur = po['duration'] - pr['duration']
    checks.append(check('число кадров', abs(d_frames) <= 1, f"{pr['frames']} → {po['frames']}", '±1',
                        f'число кадров: {pr["frames"]} → {po["frames"]}' if abs(d_frames) > 1 else None))
    checks.append(check('длительность', abs(d_dur) <= 1 / pr['fps'] + 1e-3, f"{pr['duration']:.3f} → {po['duration']:.3f} с", '±1 кадр',
                        f'длительность: {pr["duration"]:.3f} → {po["duration"]:.3f} с' if abs(d_dur) > 1 / pr['fps'] + 1e-3 else None))

    checks.append(check('размер', po['width'] >= pr['width'] and po['height'] >= pr['height'], f"{pr['width']}×{pr['height']} → {po['width']}×{po['height']}", 'не меньше оригинала',
                        f"размер уменьшился: {pr['width']}×{pr['height']} → {po['width']}×{po['height']}" if po['width'] < pr['width'] or po['height'] < pr['height'] else None))

    cr, co = cuts(ref, pr['fps']), cuts(out, pr['fps'])
    bad = match_cuts(cr, co)
    checks.append(check('склейки', not bad, f'{cr} → {co}', '±1 кадр', ('сдвиг склейки: ' + '; '.join(bad)) if bad else None))

    total = min(pr['frames'], po['frames'])
    ranges = scene_ranges(cr, total)
    scenes = scene_colors(rgb_small(ref, start, seconds), rgb_small(out, out_start, seconds), ranges)
    worst = max((s['delta_e'] for s in scenes), default=0.0)
    over = [i + 1 for i, s in enumerate(scenes) if s['delta_e'] > th['delta_e']]
    checks.append(check('цвет сцен', not over, f'макс. ΔE {worst}', f"≤ {th['delta_e']}",
                        f'уплыл цвет в сценах {over}: ΔE до {worst}' if over else None))

    ssim, psnr = ssim_psnr(ref, out, start, out_start, seconds, pr['width'], pr['height'])
    checks.append(check('SSIM', ssim >= th['ssim'], round(ssim, 4), f"≥ {th['ssim']}", f'SSIM {ssim:.4f} ниже {th["ssim"]}: результат не похож на оригинал' if ssim < th['ssim'] else None))
    checks.append(check('PSNR', psnr >= th['psnr'], round(psnr, 2), f"≥ {th['psnr']}", f'PSNR {psnr:.2f} дБ ниже {th["psnr"]}' if psnr < th['psnr'] else None))

    mw = min(po['width'], METRIC_WIDTH)  # резкость зависит от размера: мерим в размере результата (потолок 960), оригинал — бикубически вверх
    mh = round(po['height'] * mw / po['width'] / 2) * 2
    ro, _, _ = cm.frames(out, out_start, seconds, mw, mh)
    rr, _, _ = cm.frames(ref, start, seconds, mw, mh)
    n = min(len(ro), len(rr))
    flick = float(np.abs(np.diff(ro[:n], axis=0) - np.diff(rr[:n], axis=0)).mean()) if n > 1 else 0.0
    s_out, s_ref = cm.sharpness(ro), cm.sharpness(rr)
    gain = s_out / s_ref if s_ref else float('inf')
    checks.append(check('мерцание', flick <= th['flicker'], round(flick, 2), f"≤ {th['flicker']}", f'мерцание {flick:.2f} выше {th["flicker"]}' if flick > th['flicker'] else None))
    checks.append(check('резкость', gain >= th['sharp'], round(gain, 2), f"≥ {th['sharp']}", f'резкость упала: ×{gain:.2f} от оригинала' if gain < th['sharp'] else None))

    reasons = [c['why'] for c in checks if not c['ok']]
    return {'ref': os.path.basename(ref), 'out': os.path.basename(out), 'ref_info': pr, 'out_info': po,
            'checks': checks, 'scenes': scenes, 'verdict': 'fail' if reasons else 'pass', 'reasons': reasons}


def table(rep):
    lines = ['| Проверка | Значение | Порог | Итог |', '|---|---|---|---|']
    for c in rep['checks']:
        lines.append(f"| {c['name']} | {c['value']} | {c['limit']} | {'ок' if c['ok'] else 'НЕТ'} |")
    lines += ['', '| Сцена (кадры) | Lab оригинала | Lab результата | ΔE |', '|---|---|---|---|']
    for s in rep['scenes']:
        lines.append(f"| {s['frames'][0]}–{s['frames'][1]} | {s['lab_ref']} | {s['lab_out']} | {s['delta_e']} |")
    lines += ['', f"Вердикт: {rep['verdict']}" + (' — ' + '; '.join(rep['reasons']) if rep['reasons'] else '')]
    return '\n'.join(lines)


def main():
    p = argparse.ArgumentParser()
    p.add_argument('ref', help='оригинал')
    p.add_argument('out', help='результат апскейла')
    p.add_argument('--json', action='store_true', help='только JSON')
    p.add_argument('--start', type=float, default=0, help='с какой секунды брать оригинал')
    p.add_argument('--out-start', type=float, default=0)
    p.add_argument('--seconds', type=float)
    for k, v in (('ssim', SSIM_MIN), ('psnr', PSNR_MIN), ('flicker', FLICKER_MAX), ('sharp', SHARPNESS_GAIN_MIN), ('delta-e', DELTA_E_MAX)):
        p.add_argument(f'--{k}', type=float, default=v)
    a = p.parse_args()
    rep = evaluate(a.ref, a.out, a.start, a.out_start, a.seconds,
                   {'ssim': a.ssim, 'psnr': a.psnr, 'flicker': a.flicker, 'sharp': a.sharp, 'delta_e': a.delta_e})
    print(json.dumps(rep, ensure_ascii=False, indent=1) if a.json else table(rep))
    sys.exit(0 if rep['verdict'] == 'pass' else 1)


if __name__ == '__main__':
    main()
