"""Озвучка фраз моделью Qwen3-TTS с клонированием голоса: один запуск — одно задание, модель грузится один раз.

Имена взяты из официального README, раздел «Voice Clone»
(https://github.com/QwenLM/Qwen3-TTS, перечитано 09.12.2026): Qwen3TTSModel.from_pretrained,
create_voice_clone_prompt, generate_voice_clone, запись через soundfile.

На этой машине не запускался: модель и пакет qwen-tts не установлены, скачивать их по правилам проекта нельзя.

Задание (его пишет video/src/voice/qwen.ts):
  {"model": …, "device": "cuda:0", "refAudio": …, "refText": …, "lines": [{"text": …, "language": "Russian", "out": …}]}
"""

import argparse
import json


def main() -> None:
    parser = argparse.ArgumentParser(description="Озвучить фразы задания моделью Qwen3-TTS.")
    parser.add_argument("--job", required=True, help="путь к JSON-заданию")
    args = parser.parse_args()

    # Тяжёлые пакеты — после разбора аргументов: --help должен работать и там, где их нет.
    import soundfile as sf
    import torch
    from qwen_tts import Qwen3TTSModel

    with open(args.job, encoding="utf-8") as f:
        job = json.load(f)

    # attn_implementation="flash_attention_2" README только советует, а ему нужен отдельный пакет — не ставим.
    model = Qwen3TTSModel.from_pretrained(job["model"], device_map=job["device"], dtype=torch.bfloat16)
    # Образец разбирается один раз и переиспользуется для всех фраз.
    # x_vector_only_mode=False: по README режим «только x-vector» звучит хуже, а расшифровка образца у нас есть.
    prompt = model.create_voice_clone_prompt(ref_audio=job["refAudio"], ref_text=job["refText"], x_vector_only_mode=False)

    for i, line in enumerate(job["lines"], start=1):
        wavs, sr = model.generate_voice_clone(text=line["text"], language=line["language"], voice_clone_prompt=prompt)
        sf.write(line["out"], wavs[0], sr)
        print(f"{i}/{len(job['lines'])}: {line['out']}", flush=True)


if __name__ == "__main__":
    main()
