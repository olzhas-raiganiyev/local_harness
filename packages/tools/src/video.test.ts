import { execFileSync } from "node:child_process";
import { copyFileSync, cpSync, existsSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { findFfmpeg, whisperModel } from "./audio.js";
import { documentsProject, envPython, MAX_IMAGES } from "./documents.js";
import { noSandbox } from "./sandbox.js";
import { timeline } from "./video.js";

const env = join(documentsProject(), ".venv");
const ffmpeg = findFfmpeg() ?? "";
const ready = Boolean(ffmpeg) && existsSync(envPython(env));
const slides = fileURLToPath(new URL("../../../evals/tasks-docs/video-01-lesson/", import.meta.url));

let ws: Ws;
let store: Ws;
beforeEach(() => {
  store = makeWs({ sandbox: noSandbox });
  ws = makeWs({ documentsEnv: env, transcriptDir: join(store.dir, "t"), imageDir: join(store.dir, "i") });
});
afterEach(() => {
  ws.cleanup();
  store.cleanup();
});
const read = (path: string, extra = {}, w = ws) => w.run("read_file", { path, ...extra });
const ff = (...args: string[]) => execFileSync(ffmpeg, ["-v", "error", "-y", ...args], { cwd: ws.dir });
/** Видео из одноцветных сцен по две секунды, без звука. */
const colors = (name: string, list: string[]) => {
  const inputs = list.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:d=2:s=320x180:r=10`]);
  ff(...inputs, "-filter_complex", `concat=n=${list.length}:v=1:a=0`, "-pix_fmt", "yuv420p", name);
  return join(ws.dir, name);
};
const rgb = (file: string) =>
  execFileSync(envPython(env), [
    "-I",
    "-c",
    "import sys\nfrom PIL import Image\nprint(*Image.open(sys.argv[1]).getpixel((9,9)))",
    file,
  ])
    .toString()
    .split(" ")
    .map(Number);

it("речь и кадры — одним списком по времени", () => {
  const rows = timeline(
    [
      [0, "до"],
      [5, "Один."],
      [6, "Два."],
      [9, "Три."],
    ],
    [2, 9],
  );
  expect(rows).toEqual([
    { text: "[00:00] до" },
    { text: "[00:02] <кадр 1>", frame: 0 },
    { text: "[00:05] Один. Два." },
    { text: "[00:09] <кадр 2>", frame: 1 },
    { text: "[00:09] Три." },
  ]);
  expect(timeline([[1, "а"]], [])).toEqual([{ text: "[00:01] а" }]);
});

describe.skipIf(!ready)("кадры", () => {
  it("кадр на сцену, по 4 за вызов; повтор — из хранилища", async () => {
    const path = colors("a.mp4", ["red", "blue", "white", "black", "green", "yellow"]);
    const a = await read(path);
    expect(a.images).toHaveLength(MAX_IMAGES);
    expect(a.content).toMatch(/^\[Видео a\.mp4, 00:12, .*кадров: 6, строк: 6\]\n1\t\[00:00\] <кадр 1>\n/);
    expect(a.content).toContain(
      "кадры: 00:00, 00:02, 00:04, 00:06]\n… показаны строки 1–4 из 6. Дальше: offset=5",
    );
    const [r = 0, g = 0, b = 0] = rgb(a.images?.[1]?.file ?? "");
    expect(b).toBeGreaterThan(200);
    expect(r + g).toBeLessThan(60);
    const files = readdirSync(join(store.dir, "t"));
    ws.output.length = 0;
    const rest = await read(path, { offset: 5 });
    expect(rest.images).toHaveLength(2);
    expect(ws.output).toEqual([]);
    expect(readdirSync(join(store.dir, "t"))).toEqual(files);
    expect(await read(path, { offset: 7 })).toMatchObject({ isError: true });
  }, 60_000);

  // BUG-042: проба на 2,0 с видела уже новую сцену (она началась на 2,1), а вырезался кадр ровно с 2,0 — старый
  it.each([
    ["ровный ход кадров", []],
    ["переменный, как у записи экрана", ["-vf", "mpdecimate=max=0", "-fps_mode", "vfr"]],
    ["редкие опорные кадры", ["-g", "300", "-sc_threshold", "0"]],
  ])(
    "сцена сменилась между пробами — кадр новый: %s",
    async (_name, how) => {
      const list = ["red", "blue", "white", "black", "lime", "yellow", "gray", "cyan"];
      const inputs = list.flatMap((c) => ["-f", "lavfi", "-i", `color=c=${c}:d=2.1:s=320x180:r=10`]);
      ff(...inputs, "-filter_complex", `concat=n=${list.length}:v=1:a=0`, "-pix_fmt", "yuv420p", "a.mp4");
      ff("-i", "a.mp4", ...how, "b.mp4");
      const pages = [await read(join(ws.dir, "b.mp4")), await read(join(ws.dir, "b.mp4"), { offset: 5 })];
      const got = pages
        .flatMap((p) => p.images ?? [])
        .map((i) => rgb(i.file).map((x) => Math.round(x / 127)));
      expect(got).toEqual([
        [2, 0, 0],
        [0, 0, 2],
        [2, 2, 2],
        [0, 0, 0],
        [0, 2, 0],
        [2, 2, 0],
        [1, 1, 1],
        [0, 2, 2],
      ]);
    },
    60_000,
  );

  it("всё время движение: не больше 30 кадров, по всей длине, с подсказкой", async () => {
    ff("-f", "lavfi", "-i", "testsrc2=d=90:s=320x180:r=10", "-pix_fmt", "yuv420p", "m.mp4");
    const r = await read(join(ws.dir, "m.mp4"), { offset: 28 });
    expect(r.content).toMatch(/кадров: (2[89]|30), /);
    expect(r.content).toContain("Показаны не все сцены");
    expect(r.content).toMatch(/\[01:2\d\] <кадр/);
  }, 60_000);

  it("маленькая правка на слайде — новый кадр", async () => {
    ff(
      ...["-f", "lavfi", "-i", "color=c=white:d=8:s=1280x720:r=10"],
      ...[
        "-vf",
        "drawbox=x=170:y=440:w=120:h=20:color=black:t=fill:enable='gte(t,4)'",
        "-pix_fmt",
        "yuv420p",
        "s.mp4",
      ],
    );
    expect((await read(join(ws.dir, "s.mp4"))).images).toHaveLength(2);
  }, 60_000);

  it("модель без зрения, нет Whisper, битый файл", async () => {
    const path = colors("a.mp4", ["red", "blue"]);
    const bare = join(store.dir, "env");
    cpSync(env, bare, { recursive: true, verbatimSymlinks: true });
    rmSync(join(bare, "whisper.json"), { force: true });
    const own = makeWs({
      documentsEnv: bare,
      transcriptDir: join(store.dir, "x"),
      imageDir: join(store.dir, "i"),
    });
    const blind = makeWs({ documentsEnv: bare, vision: false });
    try {
      copyFileSync(path, join(own.dir, "a.mp4"));
      const r = await read(join(own.dir, "a.mp4"), {}, own);
      expect(r.content).toContain("звук не расшифрован, нужна команда harness docs install --audio");
      expect(r.images).toHaveLength(2);
      // без Whisper: об ошибке говорят сами кадры, а не звук
      expect((await read(own.file("j.mp4", "junk"), {}, own)).content).toContain("не видео");
      copyFileSync(path, join(blind.dir, "a.mp4"));
      const b = await read(join(blind.dir, "a.mp4"), {}, blind);
      expect(b).toMatchObject({ isError: true, content: expect.stringContaining("не видит картинок") });
    } finally {
      own.cleanup();
      blind.cleanup();
    }
    expect((await read(ws.file("j.mp4", "junk"))).content).toContain("повреждён");
  }, 60_000);
});

describe.skipIf(!ready || !whisperModel(env) || process.platform !== "darwin")("урок из evals", () => {
  it("три слайда и речь, каждый кадр перед своими словами", async () => {
    execFileSync("/bin/bash", ["-eu", join(slides, "setup.sh")], { cwd: ws.dir });
    const r = await read(join(ws.dir, "lesson.mp4"));
    expect(r.images).toHaveLength(3);
    const flat = r.content.replaceAll("\n", " ");
    expect(flat).toMatch(/<кадр 1>.*третий урок.*<кадр 2>.*старш\S+ смены.*<кадр 3>.*двух часов/i);
    expect(r.content).toContain("transcript-");
    // модель без зрения получает речь
    const blind = makeWs({ documentsEnv: env, vision: false, transcriptDir: join(store.dir, "t") });
    try {
      copyFileSync(join(ws.dir, "lesson.mp4"), join(blind.dir, "l.mp4"));
      const b = await read(join(blind.dir, "l.mp4"), {}, blind);
      expect(b.images).toBeUndefined();
      expect(b.content).toMatch(/кадры не показаны[\s\S]*старш\S+ смены/i);
    } finally {
      blind.cleanup();
    }
  }, 90_000);
});
