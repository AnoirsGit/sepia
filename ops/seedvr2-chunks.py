#!/usr/bin/env python3
"""SeedVR2 для длинного видео — кусками (03.12).

Нода SeedVR2 грузит все кадры в память разом: ролик 49 с при 60 к/с (2921 кадр 1504×1120) занял 54 ГБ из 62 и
положил компьютер в подкачку. Здесь ролик режется на куски по N секунд, каждый кусок идёт в ComfyUI тем же графом,
что у действия sepia «SeedVR2 · видео» (pipelines/seedvr2-video/workflow.api.json), результаты склеиваются,
звук берётся из исходника. Прервали — запуск с теми же аргументами продолжит с первого непосчитанного куска.

Запуск:  python3 ops/seedvr2-chunks.py вход.mp4 выход.mp4 [--resolution 1440] [--model …] [--seconds 3] [--only 1]
"""
import argparse, json, os, shutil, subprocess, sys, time, urllib.request, uuid
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
GRAPH = REPO / 'pipelines/seedvr2-video/workflow.api.json'


def log(msg: str) -> None:
    print(f'{time.strftime("%H:%M:%S")} {msg}', flush=True)


def comfy(url: str, path: str, body: dict | None = None):
    req = urllib.request.Request(url + path, json.dumps(body).encode() if body is not None else None,
                                 {'content-type': 'application/json'} if body is not None else {})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.load(r)


def probe(video: Path) -> dict:
    out = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_entries',
                          'stream=width,height,r_frame_rate,nb_frames:format=duration', '-of', 'json', str(video)],
                         check=True, capture_output=True, text=True).stdout
    j = json.loads(out); s = j['streams'][0]; num, den = s['r_frame_rate'].split('/')
    return {'w': s['width'], 'h': s['height'], 'fps': float(num) / float(den), 'dur': float(j['format']['duration'])}


def ensure_comfy(url: str, sepia: str = 'http://127.0.0.1:8801') -> None:
    """ComfyUI выключен (привратник гасит его после простоя) — просим sepia поднять и ждём (03.12: проба упала на этом)."""
    try:
        comfy(url, '/system_stats'); return
    except Exception:
        pass
    log('ComfyUI не отвечает — прошу sepia поднять его')
    try:
        urllib.request.urlopen(urllib.request.Request(sepia + '/api/executor/desired', json.dumps({'desired': 'up'}).encode(),
                                                      {'content-type': 'application/json'}), timeout=10)
    except Exception as e:
        log(f'sepia не ответила ({e}); жду, вдруг ComfyUI поднимут руками')
    for _ in range(60):
        time.sleep(5)
        try:
            comfy(url, '/system_stats'); log('ComfyUI поднялся'); return
        except Exception:
            pass
    raise RuntimeError('ComfyUI так и не поднялся за 5 минут')


def run_chunk(a, src: Path, dest: Path, idx: int) -> float:
    """Один кусок через ComfyUI. Возвращает секунды работы карты по отметкам ComfyUI."""
    name = f'seedvr2-chunk-{a.job}-{idx:04d}.mp4'
    inbox = Path(a.input_dir) / 'sepia'; inbox.mkdir(parents=True, exist_ok=True)
    target = inbox / name
    target.unlink(missing_ok=True)
    try:
        os.link(src, target)  # тот же диск — ссылка, без копии и без предела загрузки
    except OSError:
        shutil.copyfile(src, target)
    wf = json.loads(GRAPH.read_text())
    wf['1']['inputs']['file'] = f'sepia/{name}'
    wf['2']['inputs'].update(model=a.model, blocks_to_swap=a.blocks)
    wf['4']['inputs'].update(resolution=a.resolution, batch_size=a.batch, seed=a.seed, temporal_overlap=a.overlap, uniform_batch_size=a.uniform)
    wf['3']['inputs'].update(encode_tile_size=a.tile, decode_tile_size=a.tile, encode_tile_overlap=a.tile // 8, decode_tile_overlap=a.tile // 8)
    wf['5']['inputs']['filename_prefix'] = f'sepia-chunks/{a.job}/{idx:04d}'
    ensure_comfy(a.comfy)
    pid = str(uuid.uuid4())
    comfy(a.comfy, '/prompt', {'prompt': wf, 'prompt_id': pid, 'client_id': 'sepia-chunks'})
    while True:
        time.sleep(5)
        h = comfy(a.comfy, f'/history/{pid}')
        if pid in h and h[pid].get('status', {}).get('completed') is not None:
            break
    st = h[pid]['status']
    if st.get('status_str') != 'success':
        raise RuntimeError(f'кусок {idx}: ComfyUI ответил ошибкой: {json.dumps(st.get("messages", []))[:600]}')
    # Только то, что записала нода Save (5): в истории есть и превью входа (type=input) — его брать нельзя (03.12 так и упало).
    outs = h[pid]['outputs']
    files = [f for v in outs.get('5', {}).values() if isinstance(v, list) for f in v if isinstance(f, dict) and f.get('type') == 'output']
    files = files or [f for out in outs.values() for v in out.values() if isinstance(v, list) for f in v if isinstance(f, dict) and f.get('type') == 'output']
    if not files:
        raise RuntimeError(f'кусок {idx}: в истории нет файла результата')
    f = files[0]
    made = Path(a.output_dir) / f.get('subfolder', '') / f['filename']
    shutil.move(str(made), dest)
    target.unlink(missing_ok=True)
    marks = {m[0]: m[1].get('timestamp') for m in st.get('messages', []) if isinstance(m, list) and len(m) == 2 and isinstance(m[1], dict)}
    return ((marks.get('execution_success') or 0) - (marks.get('execution_start') or 0)) / 1000


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('input'); ap.add_argument('output')
    ap.add_argument('--model', default='seedvr2_ema_3b_fp8_e4m3fn.safetensors')
    ap.add_argument('--resolution', type=int, default=1440, help='короткая сторона результата (больше исходной)')
    ap.add_argument('--seconds', type=float, default=3, help='длина куска')
    ap.add_argument('--batch', type=int, default=5, help='кадров в пачке, 4n+1; больше — плавнее (README ноды: 5 — минимум)')
    ap.add_argument('--overlap', type=int, default=0, help='кадров перекрытия между пачками (0–16) — сглаживает стыки')
    ap.add_argument('--uniform', action='store_true', help='добивать последнюю пачку до полного размера'); ap.add_argument('--blocks', type=int, default=16)
    ap.add_argument('--seed', type=int, default=42)
    ap.add_argument('--tile', type=int, default=768, help='плитка VAE: меньше — меньше видеопамяти (1024 на 1440p упирается в 16 ГБ)')
    ap.add_argument('--only', type=int, default=0, help='посчитать только первые N кусков (проба)')
    ap.add_argument('--skip', type=int, default=0, help='пропустить первые N кусков (проба на середине ролика)')
    ap.add_argument('--comfy', default='http://127.0.0.1:8188')
    ap.add_argument('--input-dir', default=os.path.expanduser('~/Desktop/ComfyUI/input'))
    ap.add_argument('--output-dir', default=os.path.expanduser('~/Desktop/ComfyUI/output'))
    ap.add_argument('--work', default=None, help='папка кусков (по умолчанию — рядом с выходом)')
    a = ap.parse_args()
    src, out = Path(a.input).resolve(), Path(a.output).resolve()
    a.job = out.stem.replace(' ', '_')
    work = Path(a.work) if a.work else out.parent / f'.{out.stem}.chunks'
    (work / 'in').mkdir(parents=True, exist_ok=True); (work / 'out').mkdir(exist_ok=True)
    info = probe(src)
    if a.resolution <= min(info['w'], info['h']):
        log(f'внимание: короткая сторона исходника {min(info["w"], info["h"])} ≥ {a.resolution} — увеличения не будет')
    log(f'вход {info["w"]}×{info["h"]}, {info["fps"]:.2f} к/с, {info["dur"]:.1f} с; модель {a.model}, до {a.resolution}')

    if not any((work / 'in').iterdir()):
        log(f'режу на куски по {a.seconds} с…')
        subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', str(src), '-c:v', 'libx264', '-crf', '12', '-preset', 'veryfast',
                        '-c:a', 'aac', '-force_key_frames', f'expr:gte(t,n_forced*{a.seconds})', '-f', 'segment',
                        '-segment_time', str(a.seconds), '-reset_timestamps', '1', str(work / 'in' / '%04d.mp4')], check=True)
    chunks = sorted((work / 'in').glob('*.mp4'))[a.skip:]
    if a.only:
        chunks = chunks[:a.only]
    log(f'кусков: {len(chunks)}')
    t0, done_gpu = time.time(), 0.0
    for n, c in enumerate(chunks, 1):
        dest = work / 'out' / c.name
        if dest.exists():
            continue
        g = run_chunk(a, c, dest, int(c.stem))
        done_gpu += g
        left = (time.time() - t0) / n * (len(chunks) - n)
        log(f'кусок {n}/{len(chunks)} готов, карта {g:.0f} с; осталось примерно {left / 60:.0f} мин')

    parts = sorted((work / 'out').glob('*.mp4'))
    lst = work / 'list.txt'
    lst.write_text(''.join(f"file '{p}'\n" for p in parts))
    log('склеиваю и возвращаю звук…')
    cmd = ['ffmpeg', '-v', 'error', '-y', '-f', 'concat', '-safe', '0', '-i', str(lst)]
    if not a.only and not a.skip:
        cmd += ['-i', str(src), '-map', '0:v', '-map', '1:a?', '-c:a', 'copy']
    cmd += ['-c:v', 'libx265', '-crf', '16', '-preset', 'medium', '-pix_fmt', 'yuv420p', '-tag:v', 'hvc1', str(out)]
    subprocess.run(cmd, check=True)
    log(f'готово: {out} ({out.stat().st_size / 2**20:.0f} МБ), карта всего {done_gpu / 60:.0f} мин, на всё {(time.time() - t0) / 60:.0f} мин')
    return 0


if __name__ == '__main__':
    sys.exit(main())
