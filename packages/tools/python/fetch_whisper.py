"""Веса Whisper для расшифровки звука (P4-05): `harness docs install --audio`.

Закреплённая версия; уже скачанная в общий кэш Hugging Face второй раз не качается. Путь — в whisper.json
рядом с окружением: при чтении записи сети нет.
"""
import json
import os
import sys

REPO = "mlx-community/whisper-large-v3-turbo"
REVISION = "a4aaeec0636e6fef84abdcbe3544cb2bf7e9f6fb"

if __name__ == "__main__":
    os.environ.setdefault("HF_HUB_DISABLE_TELEMETRY", "1")
    from huggingface_hub import snapshot_download

    path = snapshot_download(REPO, revision=REVISION, allow_patterns=["config.json", "weights.safetensors"], token=False)
    with open(os.path.join(sys.prefix, "whisper.json"), "w", encoding="utf-8") as f:
        json.dump({"model": path}, f)
