"""Озвучка фраз моделью ESpeech-TTS-1 RL-V2 (русский F5-TTS): клон голоса по образцу, ударения RUAccent.

Перенесено из lantern (tts/espeech/espeech_worker.py), где этот голос выбран замером 08.12.2026.
Один запуск — одно задание, модель грузится один раз. Пишет WAV 24 кГц моно без обработки: эквалайзер и
громкость −16 LUFS накладываются на всю реплику после склейки (video/src/voice/espeech.ts, lineFilter).

Окружение — не наше: f5-tts, ruaccent, vocos, torch. Путь к его Python — в настройках (`python`). Веса только из
кэша Hugging Face (local_files_only), ничего не скачивается:
- модель — LeeAeron/F5TTSx-ESpeech-TTS-1_RL-V2 (safetensors-конверсия официального ESpeech/ESpeech-TTS-1_RL-V2);
- вокодер — lucasnewman/vocos-mel-24khz (тот же Vocos в safetensors);
- RUAccent 1.6 — json и onnx.

Задание (его пишет video/src/voice/espeech.ts):
  {"refAudio": …, "refText": …, "nfe": 64, "cfg": 2.5, "speed": 0.92, "seed": 42, "lines": [{"text": …, "out": …}]}
Текст фразы приходит уже с хвостом « . . .» (настройка pause.pad): на него F5 тратит обрыв конца фразы, а края
и паузы срезает и ставит заново склейка (video/src/voice/pauses.ts).
"""

import argparse
import json
import os
import re
import sys
import time

# Без сети: и RUAccent, и transformers иначе сходят на Hugging Face проверить версию.
os.environ.setdefault("HF_HUB_OFFLINE", "1")

MODEL_REPO = "LeeAeron/F5TTSx-ESpeech-TTS-1_RL-V2"
MODEL_FILE = "espeech_tts_rlv2.safetensors"
VOCODER_REPO = "lucasnewman/vocos-mel-24khz"
MODEL_CFG = dict(dim=1024, depth=22, heads=16, ff_mult=2, text_dim=512, conv_layers=4)
VOWELS = "аеёиоуыэюяАЕЁИОУЫЭЮЯ"
ACUTE = "́"


def acute_to_plus(text: str) -> str:
    """Словарь sepia ставит ударение знаком U+0301 после гласной, ESpeech ждёт «+» перед ней: «па́йтон» → «п+айтон»."""
    return re.sub(f"([{VOWELS}]){ACUTE}", r"+\1", text).replace(ACUTE, "")


def bare(word: str) -> str:
    return word.replace("+", "").replace("ё", "е").replace("Ё", "Е").lower()


class Accent:
    """RUAccent на всю фразу, но слова, где ударение уже стоит (из словаря), остаются как у автора.

    RUAccent фразу с «+» не трогает вовсе (так в демо ESpeech), и одно слово из словаря лишало бы ударений всю
    фразу. Поэтому RUAccent получает фразу без «+», а потом слова со своим ударением возвращаются на место.
    """

    def __init__(self):
        from ruaccent import RUAccent

        self.acc = RUAccent()
        self.acc.load(omograph_model_size="turbo3.1", use_dictionary=True, tiny_mode=False)

    def __call__(self, text: str) -> str:
        text = acute_to_plus(text)
        own = text.split()
        if "+" not in text:
            return self.acc.process_all(text)
        accented = self.acc.process_all(text.replace("+", "")).split()
        # Слова сверяются по счёту и по написанию; не сошлось — оставить ударения автора, остальное без RUAccent.
        if len(accented) != len(own) or any(bare(a) != bare(o) for a, o in zip(accented, own)):
            return text
        return " ".join(o if "+" in o else a for a, o in zip(accented, own))


def load_vocoder(device):
    from pathlib import Path

    from huggingface_hub import snapshot_download
    from safetensors.torch import load_file
    from vocos import Vocos

    d = Path(snapshot_download(VOCODER_REPO, local_files_only=True))
    voc = Vocos.from_hparams(str(d / "config.yaml"))
    voc.load_state_dict(load_file(str(d / "model.safetensors")))
    return voc.eval().to(device)


def load_model():
    from f5_tts.infer.utils_infer import load_model as f5_load
    from f5_tts.model import DiT
    from huggingface_hub import hf_hub_download

    ckpt = hf_hub_download(MODEL_REPO, MODEL_FILE, local_files_only=True)
    vocab = hf_hub_download(MODEL_REPO, "vocab.txt", local_files_only=True)
    return f5_load(DiT, MODEL_CFG, ckpt, vocab_file=vocab)


def main() -> None:
    parser = argparse.ArgumentParser(description="Озвучить фразы задания моделью ESpeech-TTS-1 RL-V2.")
    parser.add_argument("--job", required=True, help="путь к JSON-заданию")
    args = parser.parse_args()

    # Тяжёлые пакеты — после разбора аргументов: --help работает и там, где их нет.
    import numpy as np
    import soundfile as sf
    import torch
    from f5_tts.infer.utils_infer import infer_process

    with open(args.job, encoding="utf-8") as f:
        job = json.load(f)

    device = "cuda" if torch.cuda.is_available() else "cpu"
    t0 = time.time()
    model, vocoder, accent = load_model(), load_vocoder(device), Accent()
    print(f"espeech: загружено за {time.time() - t0:.1f} с", file=sys.stderr, flush=True)

    # F5 учится на контексте до 12 с; длиннее он режет образец по тишине, не меняя текст, — и текст с голосом расходятся.
    if sf.info(job["refAudio"]).duration > 12.5:
        print("espeech: образец длиннее 12 с — обрежьте по границе фразы", file=sys.stderr)
    ref_text = accent(job["refText"].strip())
    if not ref_text.endswith((".", "!", "?")):
        ref_text += "."
    ref_text += " "  # F5 ждёт пробел после текста образца

    for i, line in enumerate(job["lines"], start=1):
        torch.manual_seed(job["seed"])
        text = accent(line["text"])
        wav, sr, _ = infer_process(job["refAudio"], ref_text, text, model, vocoder, nfe_step=job["nfe"],
                                   cfg_strength=job["cfg"], speed=job["speed"], device=device,
                                   show_info=lambda *x: None, progress=None)
        sf.write(line["out"], np.asarray(wav, dtype=np.float32), sr)
        print(f"{i}/{len(job['lines'])}: {len(wav) / sr:.1f} с | {text}", file=sys.stderr, flush=True)


if __name__ == "__main__":
    main()
