"""Видео → главные кадры для read_file (P4-06): сцена сменилась — новый кадр.

Запуск: python -I -B video_frames.py <файл> <ffmpeg> <ответ.json>. Ответ — {"duration", "frames": [{"at", "data",
"width", "height"}, …], "skipped"} или {"error"}; прогресс — строками в stdout. Запускает хост в песочнице без сети.
"""
import json
import os
import re
import subprocess
import sys

from PIL import Image, ImageChops


sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # ключ -I убирает папку скрипта из путей
from read_document import encode  # noqa: E402

MAX_HOURS = 4
MAX_FRAMES = 30
MAX_PIXELS = 1280 * 720  # ~920 токенов: текст слайда читается, четыре кадра не съедают контекст
SAMPLES = 3600
KEYFRAMES_AFTER = 1800  # длиннее получаса — смотрим только опорные кадры, иначе декодирование занимает минуты
W, H = 160, 90
GRID = (8, 5)
CHANGED = 10  # среднее отличие самого изменившегося участка, из 255


class Refused(Exception):
    """Видео не прочитать; текст видит модель."""


def clock(seconds):
    s = int(seconds)
    return f"{s // 3600}:{s // 60 % 60:02}:{s % 60:02}" if s >= 3600 else f"{s // 60:02}:{s % 60:02}"


def command(ffmpeg, *args):
    return [ffmpeg, "-nostdin", "-y", "-v", "error", "-protocol_whitelist", "file,pipe", *args]


def probe(path, ffmpeg):
    """Длительность; в видео должна быть дорожка с изображением (обложка песни — не видео)."""
    r = subprocess.run(
        [ffmpeg, "-nostdin", "-protocol_whitelist", "file,pipe", "-i", path],
        capture_output=True, text=True, errors="replace",
    )
    streams = [x for x in r.stderr.splitlines() if re.search(r"Stream #.*Video:", x)]
    if not streams and not re.search(r"Stream #.*Audio:", r.stderr):
        raise Refused("Файл повреждён или это не видео.")
    m = re.search(r"Duration: (\d+):(\d+):([\d.]+)", r.stderr)
    seconds = int(m[1]) * 3600 + int(m[2]) * 60 + float(m[3]) if m else 0
    return seconds, any("attached pic" not in x for x in streams)


def pace(seconds):
    """Проб в секунду и ключи чтения: общие для просмотра и вырезания, иначе кадры разойдутся."""
    return min(2, SAMPLES / max(seconds, 1)), ["-skip_frame", "nokey"] if seconds > KEYFRAMES_AFTER else []


def samples(path, ffmpeg, seconds):
    """Мелкие серые кадры через равные промежутки: [(время, картинка)]."""
    fps, skip = pace(seconds)
    # start_time=0: кадр n — это время n/fps, даже если запись начинается позже
    child = subprocess.Popen(
        command(ffmpeg, *skip, "-i", path, "-map", "0:V:0", "-an", "-vf",
                f"fps={fps}:start_time=0:round=near,scale={W}:{H}", "-f", "rawvideo", "-pix_fmt", "gray", "pipe:1"),
        stdout=subprocess.PIPE,
    )
    out = []
    while len(data := child.stdout.read(W * H)) == W * H:
        out.append((len(out) / fps, Image.frombytes("L", (W, H), data)))
        if len(out) % 600 == 0:
            print(f"Просмотрено {clock(out[-1][0])} из {clock(seconds)}", flush=True)
        if len(out) > 2 * SAMPLES:
            child.kill()
            break
    child.wait()
    return out


def change(a, b):
    """Отличие по самому изменившемуся участку: новая строка на слайде меняет мало точек."""
    return ImageChops.difference(a, b).resize(GRID, Image.Resampling.BOX).getextrema()[1]


def scenes(shots, limit=MAX_FRAMES):
    """Время кадров: первый и каждый заметно новый, когда картинка успокоилась. Второе значение — взяты не все."""
    picked, i = [(255, 0)], 1  # (насколько отличается, номер)
    while i < len(shots):
        before = shots[picked[-1][1]][1]
        if change(before, shots[i][1]) >= CHANGED:
            last = min(i + 3, len(shots) - 1)  # переход между слайдами: ждём до трёх проб
            while i < last and change(shots[i][1], shots[i + 1][1]) >= CHANGED:
                i += 1
            if (diff := change(before, shots[i][1])) >= CHANGED:
                picked.append((diff, i))
        i += 1
    if len(picked) <= limit:
        return [shots[i][0] for _, i in picked], False
    # сцен больше предела: по одной, самой заметной, из каждой части видео
    best = {}
    for diff, i in picked:
        part = i * limit // len(shots)
        if part not in best or diff > best[part][0]:
            best[part] = (diff, i)
    return [shots[i][0] for _, i in sorted(best.values(), key=lambda x: x[1])], True


def frame(path, ffmpeg, at, seconds):
    """Тот самый кадр, который видели при просмотре. Проба берёт ближайший кадр, и он бывает позже своей отметки:
    просто «-ss at» отдавал бы предыдущий слайд (BUG-042)."""
    fps, skip = pace(seconds)
    file = os.path.join(os.environ["TMPDIR"], "frame.png")
    if os.path.exists(file):
        os.remove(file)
    scale = f"scale='trunc(iw*min(1,sqrt({MAX_PIXELS}/(iw*ih)))/2)*2':-2"
    subprocess.run(
        command(ffmpeg, *skip, "-noaccurate_seek", "-ss", f"{at:.3f}", "-copyts", "-start_at_zero", "-i", path,
                "-map", "0:V:0", "-frames:v", "1", "-vf", f"fps={fps}:start_time={at:.6f}:round=near,{scale}", file),
        capture_output=True,
    )
    if not os.path.exists(file):
        return None
    with Image.open(file) as im:
        return encode(im, at=round(at, 2))


def main(path, ffmpeg):
    seconds, moving = probe(path, ffmpeg)
    if seconds > MAX_HOURS * 3600:
        raise Refused(f"Видео длиннее {MAX_HOURS} часов. Раздели его на части через ffmpeg.")
    if not moving:
        return {"duration": seconds, "frames": [], "skipped": False}
    print(f"Длительность {clock(seconds)}, выбираю кадры…", flush=True)
    shots = samples(path, ffmpeg, seconds)
    if not shots:
        raise Refused("Файл повреждён: в видео нет кадров.")
    times, skipped = scenes(shots)
    frames = [f for t in times if (f := frame(path, ffmpeg, t, seconds))]
    print(f"Кадров: {len(frames)}", flush=True)
    return {"duration": seconds, "frames": frames, "skipped": skipped}


if __name__ == "__main__":
    source, ffmpeg, answer = sys.argv[1:]
    try:
        result = main(source, ffmpeg)
    except Refused as e:
        result = {"error": str(e)}
    with open(answer, "w", encoding="utf-8") as f:
        json.dump(result, f, ensure_ascii=False)
