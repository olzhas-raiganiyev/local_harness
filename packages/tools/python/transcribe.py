"""Звук → текст с метками времени для read_file (P4-05): ffmpeg и Whisper (MLX).

Запуск: python -I -B transcribe.py <файл> <ffmpeg> <папка модели> <ответ.json>. Прогресс — строками в stdout,
ответ — JSON {"duration", "language", "segments": [[начало, текст], …]} или {"error"}. Процесс живёт одну запись:
модель (~1,6 ГБ) освобождается вместе с ним. Запускает хост в песочнице без сети, во временной папке.
"""
import json
import os
import re
import subprocess
import sys

RATE = 16_000
FRAME = RATE // 50  # 20 мс
MAX_HOURS = 4
KEEP_SILENCE = 1.5  # секунд остаётся от длинной паузы: короче — Whisper сливает реплики под одной меткой
LONG_SILENCE = 2.0
BLOCK_SECONDS = 300
FASTEST = 30  # знаков в секунду: быстрее человек не говорит
# Титры из обучающих данных: Whisper пишет их вместо шума и музыки
CREDITS = re.compile(
    r"\W*(субтитры\s+(сделал|создавал|подогнал|делал|добавил)|редактор субтитров|спасибо за субтитры|"
    r"subtitles by|subtitled by|amara\.org).*",
    re.I | re.S,
)


class Refused(Exception):
    """Запись не прочитать; текст видит модель."""


class Mute(Refused):
    """Звуковой дорожки нет: для видео это не ошибка."""


def decode(path, ffmpeg):
    """Первая звуковая дорожка → моно 16 кГц на диске: часы записи не занимают память."""
    raw = os.path.join(os.environ["TMPDIR"], "audio.pcm")
    r = subprocess.run(
        [ffmpeg, "-nostdin", "-y", "-v", "error", "-protocol_whitelist", "file,pipe", "-i", path, "-map", "0:a:0", "-vn",
         "-ac", "1", "-ar", str(RATE), "-t", str(MAX_HOURS * 3600 + 1), "-f", "s16le", raw],
        capture_output=True, text=True, errors="replace",
    )
    if not os.path.exists(raw) or os.path.getsize(raw) < 2 * FRAME:
        if "matches no streams" in r.stderr:
            raise Mute("В файле нет звуковой дорожки.")
        raise Refused("Файл повреждён или это не звукозапись.")
    return raw


def heard(pcm, loudest=50):
    """Номера кадров, где слышен голос. Громкость речи — по самым громким кадрам: речи в записи может быть и 1 %."""
    import numpy as np

    n = len(pcm) // FRAME
    if not n:
        return np.empty(0, dtype=np.int64)
    level = np.empty(n, dtype=np.float32)
    for i in range(0, n, 50_000):
        part = pcm[i * FRAME : min(n, i + 50_000) * FRAME].reshape(-1, FRAME).astype(np.float32) / 32768
        level[i : i + len(part)] = np.sqrt((part**2).mean(axis=1))
    low, high = float(np.percentile(level, 10)), float(np.median(np.sort(level)[-loudest:]))
    if high < 1.5 * low:
        return np.empty(0, dtype=np.int64)  # ровный шум: у речи громкость всё время меняется
    return np.flatnonzero(level > max(3e-4, 0.02 * high, min(2 * low, 0.1 * high)))


def said(pcm, segments):
    """Фразы без выдуманных: после речи Whisper иногда дописывает «Продолжение следует…», хотя звука уже нет.

    Признак — фраза началась, когда звук кончается, и успеть её сказать нельзя. Сказанная вслух остаётся.
    """
    loud = heard(pcm)
    if not len(loud):
        return list(segments)
    end = (int(loud[-1]) + 1) * FRAME / RATE

    def invented(s):
        left = end - s["start"]
        return left < 0.5 and len(s["text"].strip()) > 10 + FASTEST * max(0.0, left)

    return [s for s in segments if not invented(s)]


def speech(pcm, loudest=50):
    """Куски записи [начало, конец) в отсчётах без длинной тишины: на тишине Whisper выдумывает текст."""
    import numpy as np

    loud = heard(pcm, loudest)
    if not len(loud):
        return []
    breaks = np.flatnonzero(np.diff(loud) * FRAME > LONG_SILENCE * RATE)
    pad = int(KEEP_SILENCE / 2 * RATE)
    starts = [loud[0], *loud[breaks + 1]]
    ends = [*loud[breaks], loud[-1]]
    return [(max(0, int(a) * FRAME - pad), min(len(pcm), (int(b) + 1) * FRAME + pad)) for a, b in zip(starts, ends)]


def quietest(pcm, a, b):
    """Самое тихое место в [a, b): здесь длинную запись можно разрезать, не задев слово."""
    import numpy as np

    size = RATE // 5
    n = (b - a) // size
    part = pcm[a : a + n * size].reshape(n, size).astype(np.float32)
    return a + int((part**2).mean(axis=1).argmin()) * size + size // 2


def blocks(pcm, pieces):
    """Куски речи → блоки до 5 минут: между ними печатается прогресс."""
    limit = BLOCK_SECONDS * RATE
    block, size = [], 0
    for a, b in pieces:
        while size + b - a > limit:
            room = a + limit - size
            cut = quietest(pcm, max(a, room - 30 * RATE), room) if room - a > 30 * RATE else a
            if cut > a:
                block.append((a, cut))
            yield block
            block, size, a = [], 0, cut
        block.append((a, b))
        size += b - a
    if block:
        yield block


def clock(seconds):
    s = int(seconds)
    return f"{s // 3600}:{s // 60 % 60:02}:{s % 60:02}" if s >= 3600 else f"{s // 60:02}:{s % 60:02}"


def transcribe(path, ffmpeg, model):
    import mlx_whisper
    import numpy as np

    pcm = np.memmap(decode(path, ffmpeg), dtype=np.int16, mode="r")
    total = len(pcm) / RATE
    if total > MAX_HOURS * 3600:
        raise Refused(f"Запись длиннее {MAX_HOURS} часов. Раздели её на части через ffmpeg.")
    language, out = None, []
    print(f"Длительность {clock(total)}, распознаю…", flush=True)
    for block in blocks(pcm, speech(pcm)):
        sound = np.concatenate([pcm[a:b] for a, b in block])
        r = mlx_whisper.transcribe(
            sound.astype(np.float32) / 32768, path_or_hf_repo=model, language=language, verbose=None,
            condition_on_previous_text=False,
        )
        language = language or r["language"]
        for s in said(sound, r["segments"]):
            text = " ".join(s["text"].split())
            if not text or CREDITS.fullmatch(text):
                continue
            at = int(s["start"] * RATE)  # позиция в склейке → время в записи
            for a, b in block:
                if at < b - a:
                    break
                at -= b - a
            out.append([round((min(a + at, b)) / RATE, 2), text])
        print(f"Распознано {clock(block[-1][1] / RATE)} из {clock(total)}", flush=True)
    return {"duration": round(total, 2), "language": language, "segments": out}


if __name__ == "__main__":
    source, ffmpeg, model, answer = sys.argv[1:]
    try:
        result = transcribe(source, ffmpeg, model)
    except Refused as e:
        result = {"error": str(e), "mute": isinstance(e, Mute)}
    with open(answer, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
