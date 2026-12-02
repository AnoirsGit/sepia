#!/usr/bin/env bash
# Делает демо-файлы для экрана сравнения (подделка API): «оригинал» поменьше и несколько «увеличенных»,
# которые заметно отличаются друг от друга. Нужен только ffmpeg; результат лежит в git, так что
# запускать повторно нужно лишь при смене набора. Пишет и demo-manifest.json — размеры и вес для Media.
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=public/demo
mkdir -p "$OUT"
F="ffmpeg -hide_banner -loglevel error -y"

# Два «снимка»: фрактал (много мелких деталей) и тестовая таблица (линии, текст, градиенты).
$F -f lavfi -i "mandelbrot=s=768x768:start_x=-0.7436:start_y=0.1318:start_scale=0.004:maxiter=500" -frames:v 1 /tmp/sepia-src-a.png
$F -f lavfi -i "testsrc2=s=768x768:d=1" -frames:v 1 /tmp/sepia-src-b.png

# Увеличения: разные фильтры вместо настоящих моделей — важно, чтобы разница была видна глазом.
up() { # исходник имя размер цепочка
  $F -i "$1" -vf "scale=192:192:flags=area" -frames:v 1 "$OUT/$2-orig.png"
  $F -i "$OUT/$2-orig.png" -vf "scale=$3:$3:flags=lanczos,unsharp=7:7:1.8:7:7:0.0"            -q:v 4 "$OUT/$2-4x-UltraSharp.jpg"
  $F -i "$OUT/$2-orig.png" -vf "scale=$3:$3:flags=bicubic,hqdn3d=3:3:6:6"                     -q:v 4 "$OUT/$2-4x_NMKD-Siax_200k.jpg"
  $F -i "$OUT/$2-orig.png" -vf "scale=$3:$3:flags=lanczos,unsharp=5:5:0.6,eq=contrast=1.06"   -q:v 4 "$OUT/$2-4xLSDIR.jpg"
  $F -i "$OUT/$2-orig.png" -vf "scale=$3:$3:flags=bicubic,gblur=sigma=1.1,eq=saturation=1.2"  -q:v 4 "$OUT/$2-RealESRGAN_x4plus.jpg"
}
up /tmp/sepia-src-a.png fractal 768
up /tmp/sepia-src-b.png chart 768

# Видео: маленький «оригинал» и два увеличенных, со звуком.
$F -f lavfi -i "mandelbrot=s=640x360:rate=24:start_scale=0.01:maxiter=300" -f lavfi -i "sine=f=330:d=3" -t 3 -vf "format=yuv420p" -c:v libx264 -crf 14 -an /tmp/sepia-vsrc.mp4
$F -i /tmp/sepia-vsrc.mp4 -f lavfi -i "sine=f=330:d=3" -t 3 -vf "scale=320:180:flags=area,format=yuv420p" -c:v libx264 -crf 26 -c:a aac -b:a 48k -shortest "$OUT/clip-orig.mp4"
$F -i "$OUT/clip-orig.mp4" -vf "scale=640:360:flags=bicubic,gblur=sigma=0.6,format=yuv420p" -c:v libx264 -crf 30 -c:a copy "$OUT/clip-RealESRGAN_x2plus.mp4"
$F -i "$OUT/clip-orig.mp4" -vf "scale=1280:720:flags=lanczos,unsharp=7:7:1.6,format=yuv420p" -c:v libx264 -crf 34 -c:a copy "$OUT/clip-4x-UltraSharp.mp4"
$F -i "$OUT/clip-orig.mp4" -vf "scale=960:540:flags=bicubic,hqdn3d=3:3:6:6,format=yuv420p" -c:v libx264 -crf 32 -c:a copy "$OUT/clip-4x_NMKD-Siax_200k.mp4"

# Смена стиля: «оригинал» и восемь заметно разных стилей из одного кадра (подделка пресетов style-edit).
# Фильтры вместо настоящей LoRA: нужно, чтобы глазом было видно, чем стили отличаются друг от друга.
S="$OUT/fractal-4x-UltraSharp.jpg"
$F -i "$S" -q:v 5 "$OUT/portrait-orig.jpg"
st() { $F -i "$S" -vf "$2" -q:v 6 "$OUT/portrait-$1.jpg"; }
st photo "eq=contrast=1.08:saturation=0.82:gamma=0.95,noise=alls=7:allf=t,vignette=PI/6"
st anime "lutrgb=r='trunc(val/52)*52':g='trunc(val/52)*52':b='trunc(val/52)*52',eq=saturation=1.5,unsharp=5:5:1.2"
st 3d "gblur=sigma=1.6,eq=saturation=1.9:contrast=1.15:brightness=0.04,vignette=PI/4"
st oil "avgblur=sizeX=5,unsharp=7:7:1.4,eq=saturation=1.35"
st watercolor "gblur=sigma=2.4,eq=saturation=0.6:brightness=0.12:contrast=0.85,curves=preset=lighter"
st comic "eq=contrast=1.7:saturation=1.9,lutrgb=r='trunc(val/64)*64':g='trunc(val/64)*64':b='trunc(val/64)*64',unsharp=3:3:2.0"
st cyberpunk "hue=h=285:s=2.2,eq=contrast=1.25:saturation=1.7,curves=r='0/0 0.5/0.35 1/1':b='0/0.1 0.5/0.65 1/1'"
st sketch "format=gray,edgedetect=low=0.06:high=0.22,negate,format=yuv420p"

python3 - <<'PY'
import json, os, subprocess
out = 'public/demo'
m = {}
for f in sorted(os.listdir(out)):
    if f.endswith('.json'): continue
    p = os.path.join(out, f)
    r = json.loads(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries','stream=width,height,r_frame_rate:format=duration','-of','json',p]))
    st = r['streams'][0]
    vid = f.endswith('.mp4')
    m[f] = {'kind': 'video' if vid else 'image', 'width': st['width'], 'height': st['height'],
            'seconds': round(float(r['format']['duration']), 2) if vid else None, 'bytes': os.path.getsize(p)}
    if vid:
        a, b = st['r_frame_rate'].split('/')
        m[f]['fps'] = round(int(a) / int(b), 2)
json.dump(m, open('src/shared/api/demo-manifest.json', 'w'), indent=1, ensure_ascii=False)
PY
du -sh "$OUT"
