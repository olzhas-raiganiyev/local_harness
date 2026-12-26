"""Диктовка (U-02): Whisper загружается, пока человек говорит, и распознаёт сразу, как он закончил.

Запуск: python -I -B dictate.py <папка модели>. Готов — печатает {"ready": true}. Дальше на каждую строку stdin
{"id", "audio", "hint"} отвечает строкой {"id", "text"} или {"id", "error"}. Запись — WAV 16 кГц моно, ffmpeg не нужен.
stdin закрылся — процесс кончается, и модель (~1,6 ГБ) освобождается. Запускает хост в песочнице без сети.
"""
import json
import os
import sys
import wave

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # -I убирает папку скрипта из путей

from transcribe import CREDITS, RATE, Refused, blocks, said, speech  # noqa: E402

LOUDEST = 8  # 160 мс: «да» короче секунды, а щелчок мыши короче 40 мс
UNSURE = -1.5  # у речи даже под сильным шумом выше −1; ниже бывает «текст» вместо вздоха


def read(path):
    import numpy as np

    try:
        with wave.open(path) as w:
            if (w.getframerate(), w.getnchannels(), w.getsampwidth()) != (RATE, 1, 2):
                raise Refused("Запись не в том виде: нужен звук 16 кГц, один канал.")
            return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16)
    except (wave.Error, EOFError):
        raise Refused("Запись повреждена.") from None


def recognize(pcm, model, hint=None):
    import mlx_whisper
    import numpy as np

    language, out = None, []
    for block in blocks(pcm, speech(pcm, LOUDEST)):
        sound = np.concatenate([pcm[a:b] for a, b in block])
        # прежний текст идёт в следующее окно вместе с подсказкой: иначе названия верны только первые 30 с
        r = mlx_whisper.transcribe(
            sound.astype(np.float32) / 32768, path_or_hf_repo=model, language=language, verbose=None,
            condition_on_previous_text=True, initial_prompt=hint or None,
        )
        language = language or r["language"]
        for s in said(sound, r["segments"]):
            text = " ".join(s["text"].split())
            if text and s["avg_logprob"] > UNSURE and not CREDITS.fullmatch(text):
                out.append(text)
    return " ".join(out)


def main(model):
    # в stdout — только ответы: библиотеки иногда печатают своё
    answers = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    sys.stdin.reconfigure(encoding="utf-8")

    def answer(**body):
        answers.write(json.dumps(body, ensure_ascii=False) + "\n")
        answers.flush()

    import mlx_whisper
    import numpy as np

    # тишина загружает веса и готовит модель: первая фраза не ждёт
    mlx_whisper.transcribe(np.zeros(RATE, dtype=np.float32), path_or_hf_repo=model, verbose=None)
    answer(ready=True)
    for line in sys.stdin:
        ask = json.loads(line)
        try:
            answer(id=ask["id"], text=recognize(read(ask["audio"]), model, ask.get("hint")))
        except Refused as e:
            answer(id=ask["id"], error=str(e))


if __name__ == "__main__":
    main(sys.argv[1])
