"""Проверка озвучки распознаванием и выравнивание слов — две команды одного скрипта, одно окружение Python.

Перенесено из lantern (tts/asr_check.py и tts/align.py). Окружение — не наше: faster-whisper, num2words, librosa,
soundfile, ctc-forced-aligner, torch. Модели только из кэша Hugging Face, ничего не скачивается.

  python speech_check.py asr --job job.json --out result.json
    job: {"language": "ru", "device": "cpu", "lines": [{"id": …, "text": …, "wav": …}]}
    result: {"lines": [{"id": …, "heard": …, "ref": …, "hyp": …}]} — ref и hyp уже нормализованы;
    CER и пропуски считает video/src/voice/asr.ts: там их видно тестам.

  python speech_check.py align --job job.json --out result.json
    job: {"language": "ru", "device": "cpu", "lines": [{"id": …, "words": ["слово", …], "wav": …}]}
    result: {"lines": [{"id": …, "spans": [[startMs, endMs], …]}]} — по метке на каждое слово задания.

Модели:
- Whisper — mobiuslabsgmbh/faster-whisper-large-v3-turbo (MIT);
- выравнивание — MahmoudAshraf/mms-300m-1130-forced-aligner (CC-BY-NC-4.0: только некоммерческое использование).
"""

import argparse
import json
import os
import re
import sys

os.environ.setdefault("HF_HUB_OFFLINE", "1")

WHISPER = "mobiuslabsgmbh/faster-whisper-large-v3-turbo"
ALIGNER = "MahmoudAshraf/mms-300m-1130-forced-aligner"
# Код языка для uroman в выравнивателе (ISO 639-3); Whisper берёт двухбуквенный.
ISO3 = {"ru": "rus", "en": "eng"}


def norm(s: str, language: str) -> str:
    """Числа словами (Whisper пишет «1100», а диктор говорит словами), без знаков и ударений, ё → е, нижний регистр."""
    from num2words import num2words

    s = re.sub(r"(?<=\d)[ \u00a0](?=\d{3}\b)", "", s)  # «1 100» — одно число
    s = re.sub(r"\d+(?:[.,]\d+)?",
               lambda m: " ".join(num2words(int(x), lang=language) for x in re.split(r"[.,]", m.group())), s)
    s = s.replace("+", "").replace("\u0301", "").lower().replace("ё", "е")
    return re.sub(r"\s+", " ", re.sub(r"[^\w\s]", " ", s)).strip()


def asr(job):
    import librosa
    import soundfile as sf
    from faster_whisper import WhisperModel

    device = job["device"]
    model = WhisperModel(WHISPER, device=device, compute_type="float16" if device == "cuda" else "int8")
    out = []
    for line in job["lines"]:
        x, sr = sf.read(line["wav"], dtype="float32")
        segments, _ = model.transcribe(librosa.resample(x, orig_sr=sr, target_sr=16000), language=job["language"], beam_size=5)
        heard = " ".join(s.text.strip() for s in segments)
        out.append({"id": line["id"], "heard": heard, "ref": norm(line["text"], job["language"]), "hyp": norm(heard, job["language"])})
        print(f"asr {line['id']}: {heard}", file=sys.stderr, flush=True)
    return out


def align(job):
    import torch
    from ctc_forced_aligner import (generate_emissions, get_alignments, get_spans, load_alignment_model, load_audio,
                                    postprocess_results, preprocess_text)
    from huggingface_hub import snapshot_download

    model, tokenizer = load_alignment_model(job["device"], model_path=snapshot_download(ALIGNER, local_files_only=True),
                                            dtype=torch.float32)
    out = []
    for line in job["lines"]:
        words = line["words"]
        wave = load_audio(line["wav"], model.dtype, model.device)
        emissions, stride = generate_emissions(model, wave, batch_size=4)
        tokens, starred = preprocess_text(" ".join(words), romanize=True, language=ISO3.get(job["language"], job["language"]))
        segments, scores, blank = get_alignments(emissions, tokens, tokenizer)
        stamps = postprocess_results(starred, get_spans(tokens, segments, blank), stride, scores)
        spans = [[round(t["start"] * 1000), round(t["end"] * 1000)] for t in stamps]
        out.append({"id": line["id"], "spans": spans})
        print(f"align {line['id']}: слов {len(words)}, меток {len(spans)}", file=sys.stderr, flush=True)
    return out


def main() -> None:
    parser = argparse.ArgumentParser(description="Проверка озвучки распознаванием (asr) и выравнивание слов (align).")
    parser.add_argument("command", choices=["asr", "align"])
    parser.add_argument("--job", required=True)
    parser.add_argument("--out", required=True)
    args = parser.parse_args()
    with open(args.job, encoding="utf-8") as f:
        job = json.load(f)
    lines = asr(job) if args.command == "asr" else align(job)
    with open(args.out, "w", encoding="utf-8") as f:
        json.dump({"lines": lines}, f, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
