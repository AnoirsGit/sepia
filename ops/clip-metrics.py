#!/usr/bin/env python3
"""Резкость и мерцание ролика — те же две метрики, что в docs/notes.md «04.12 — мерцание SeedVR2 и мыло ESRGAN».

Запуск:  python3 ops/clip-metrics.py результат.mp4 [--ref оригинал.mp4] [--start 24] [--seconds 3] [--size 1934x1440]

Резкость — дисперсия лапласиана серого кадра (засчитывает и зерно: чистящие модели проигрывают).
Мерцание — среднее |Δвыход − Δоригинал| по соседним кадрам, 0–255; нужен --ref, оригинал приводится к размеру
результата. Без --ref печатает только резкость. Нужны ffmpeg и numpy. Если результат уже вырезан по времени, а
оригинал целый — --start относится к оригиналу, у результата берётся начало (--out-start 0, по умолчанию).
--size — мерить в этом размере (результат и оригинал пересчитываются бикубически): резкость зависит от размера, и
варианты сравнивают в одном. Таблица 05.12 в docs/notes.md померена в 1934×1440 по куску in/0008.mp4 (24–27 с).
"""
import argparse
import subprocess

import numpy as np


def frames(path, start, seconds, w=None, h=None):
    if w is None:
        out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                              'stream=width,height', '-of', 'csv=p=0', path], capture_output=True, text=True, check=True)
        w, h = map(int, out.stdout.strip().split(','))
    cmd = ['ffmpeg', '-v', 'error', '-ss', str(start), '-t', str(seconds), '-i', path, '-an']
    if w is not None:
        cmd += ['-vf', f'scale={w}:{h}:flags=bicubic']
    cmd += ['-f', 'rawvideo', '-pix_fmt', 'gray', '-']
    raw = subprocess.run(cmd, capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w).astype(np.float32), w, h


def sharpness(fr):
    lap = (-4 * fr[:, 1:-1, 1:-1] + fr[:, :-2, 1:-1] + fr[:, 2:, 1:-1] + fr[:, 1:-1, :-2] + fr[:, 1:-1, 2:])
    return float(lap.var(axis=(1, 2)).mean())


def main():
    p = argparse.ArgumentParser()
    p.add_argument('video')
    p.add_argument('--ref')
    p.add_argument('--start', type=float, default=24)
    p.add_argument('--out-start', type=float, default=0)
    p.add_argument('--seconds', type=float, default=3)
    p.add_argument('--size', help='WxH: мерить в этом размере')
    a = p.parse_args()
    w = h = None
    if a.size:
        w, h = map(int, a.size.lower().split('x'))
    out, w, h = frames(a.video, a.out_start, a.seconds, w, h)
    print(f'кадров {len(out)}, {w}×{h}, резкость {sharpness(out):.1f}')
    if a.ref:
        ref, _, _ = frames(a.ref, a.start, a.seconds, w, h)
        n = min(len(out), len(ref))
        d = np.abs(np.diff(out[:n], axis=0) - np.diff(ref[:n], axis=0)).mean()
        print(f'резкость оригинала {sharpness(ref):.1f}, мерцание {d:.2f}')


if __name__ == '__main__':
    main()
