"""Тесты приёмки апскейла на синтетике из ffmpeg. Запуск:  python3 -m unittest ops/test_upscale_qa.py

Оригинал — три сцены по секунде (30 к/с, 320×180). «Результат» делаем фильтрами ffmpeg: каждый тест ломает ровно одно.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.dont_write_bytecode = True
HERE = os.path.dirname(os.path.abspath(__file__))
SCRIPT = os.path.join(HERE, 'upscale-qa.py')
FPS = 30
SCENES = ['testsrc2=s=320x180:r=30', 'smptebars=s=320x180:r=30', 'mandelbrot=s=320x180:r=30']


def ff(*args):
    subprocess.run(['ffmpeg', '-v', 'error', '-y', *args], check=True, stdin=subprocess.DEVNULL)


def make_source(path, frames=(30, 30, 30)):
    """Три сцены разной длины подряд (склейки на кадрах frames[0], frames[0]+frames[1])."""
    parts = []
    inputs = []
    for i, (src, n) in enumerate(zip(SCENES, frames)):
        inputs += ['-f', 'lavfi', '-i', f'{src}']
        parts.append(f'[{i}:v]trim=end_frame={n},setpts=PTS-STARTPTS[v{i}]')
    graph = ';'.join(parts) + ';' + ''.join(f'[v{i}]' for i in range(3)) + 'concat=n=3:v=1:a=0,format=yuv420p[o]'
    ff(*inputs, '-filter_complex', graph, '-map', '[o]', '-c:v', 'libx264', '-crf', '10', path)


def encode(src, out, vf):
    ff('-i', src, '-vf', vf, '-c:v', 'libx264', '-crf', '10', '-pix_fmt', 'yuv420p', out)


def run_qa(ref, out, *extra):
    p = subprocess.run([sys.executable, SCRIPT, ref, out, '--json', *extra], capture_output=True, text=True)
    return p.returncode, json.loads(p.stdout)


class UpscaleQa(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        base = os.path.expanduser('~/.cache/sepia-upscale-qa')
        os.makedirs(base, exist_ok=True)
        cls.dir = tempfile.mkdtemp(dir=base)
        cls.ref = os.path.join(cls.dir, 'ref.mp4')
        make_source(cls.ref)

    @classmethod
    def tearDownClass(cls):
        shutil.rmtree(cls.dir, ignore_errors=True)

    def path(self, name):
        return os.path.join(self.dir, name)

    def test_clean_upscale_passes(self):
        out = self.path('clean.mp4')
        encode(self.ref, out, 'scale=640:360:flags=lanczos')
        code, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'pass', rep['reasons'])
        self.assertEqual(code, 0)
        self.assertEqual(len(rep['scenes']), 3)

    def test_cut_shifted_by_3_frames(self):
        shifted = self.path('shifted-src.mp4')
        make_source(shifted, frames=(33, 30, 27))  # та же длина 90 кадров, первая склейка на 3 кадра позже
        out = self.path('shifted.mp4')
        encode(shifted, out, 'scale=640:360:flags=lanczos')
        code, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'fail')
        self.assertIn('сдвиг склейки', ' '.join(rep['reasons']))
        self.assertEqual(code, 1)

    def test_color_drift(self):
        out = self.path('color.mp4')
        encode(self.ref, out, 'scale=640:360:flags=lanczos,eq=gamma_r=1.5:gamma_b=0.7')
        _, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'fail')
        self.assertIn('уплыл цвет', ' '.join(rep['reasons']))

    def test_extra_frame(self):
        out = self.path('extra.mp4')
        encode(self.ref, out, 'scale=640:360:flags=lanczos,tpad=stop=2:stop_mode=clone')
        _, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'fail')
        self.assertIn('число кадров', ' '.join(rep['reasons']))

    def test_downscaled_copy_with_extra_frame(self):
        out = self.path('small.mp4')
        encode(self.ref, out, 'scale=160:90,tpad=stop=2:stop_mode=clone')
        _, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'fail')
        reasons = ' '.join(rep['reasons'])
        self.assertIn('число кадров', reasons)
        self.assertIn('размер уменьшился', reasons)

    def test_invented_content_caught_by_ssim(self):
        out = self.path('invented.mp4')
        encode(self.ref, out, 'scale=640:360:flags=lanczos,noise=alls=60:allf=t')
        _, rep = run_qa(self.ref, out)
        self.assertEqual(rep['verdict'], 'fail')


if __name__ == '__main__':
    unittest.main()
