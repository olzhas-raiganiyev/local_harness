import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { makeWs, type Ws } from "./__tests__/helpers.js";
import { clock, findFfmpeg, stored, transcriptLines, whisperModel } from "./audio.js";
import { documentsProject, envPython } from "./documents.js";
import { defaultSandbox, noSandbox } from "./sandbox.js";
import { agentTemp } from "./temp.js";

const env = join(documentsProject(), ".venv");
const ffmpeg = findFfmpeg();
const real = Boolean(ffmpeg && existsSync(envPython(env)) && whisperModel(env));
const seatbelt = defaultSandbox().kind === "seatbelt";

let ws: Ws;
let store: Ws;
beforeEach(() => {
  store = makeWs({ sandbox: noSandbox });
  ws = makeWs({ documentsEnv: env, transcriptDir: join(store.dir, "t") });
});
afterEach(() => {
  ws.cleanup();
  store.cleanup();
});
const read = (path: string, extra = {}, w = ws, opts = {}) => w.run("read_file", { path, ...extra }, opts);

it("строки: метка начала, конец предложения, длинная пауза", () => {
  expect([clock(5.9), clock(3599), clock(3661)]).toEqual(["00:05", "59:59", "1:01:01"]);
  const long = "а".repeat(158);
  expect(
    transcriptLines([
      [0, "Раз."],
      [2, "Два."],
      [40, `${long}.`],
      [50, "Три,"],
      [52, long],
      [60, "четыре."],
    ]),
  ).toEqual(["[00:00] Раз. Два.", `[00:40] ${long}.`, `[00:50] Три, ${long} четыре.`]);
  expect(
    transcriptLines([
      [0, "Раз."],
      [30, "Два."],
    ]),
  ).toEqual(["[00:00] Раз.", "[00:30] Два."]);
  expect(transcriptLines([])).toEqual([]);
});

it("не установлено — говорит, какой командой поставить", async () => {
  const own = makeWs({ sandbox: noSandbox, documentsEnv: join(store.dir, "нет") });
  try {
    const r = await read(own.file("a.mp3", "x"), {}, own);
    expect(r).toMatchObject({
      isError: true,
      content: expect.stringContaining("harness docs install --audio"),
    });
    expect(await read("/etc/a.mp3", {}, own)).toMatchObject({ isError: true });
  } finally {
    own.cleanup();
  }
});

describe("готовый ответ на диске", () => {
  it("второй раз не считается, а дата файла обновляется: уборка видит, что он ещё нужен", async () => {
    const file = join(ws.dir, "transcripts", "a.json");
    let made = 0;
    const make = async () => ({ n: ++made });
    expect(await stored(file, make)).toEqual({ n: 1 });
    const old = new Date(Date.now() - 40 * 24 * 60 * 60_000);
    utimesSync(file, old, old);
    expect(await stored(file, make)).toEqual({ n: 1 });
    expect(Date.now() - statSync(file).mtimeMs).toBeLessThan(60_000);
  });
});

/** Окружение, где вместо Python — скрипт: проверяем хост, а не распознавание. */
describe.skipIf(!ffmpeg)("хост: хранение, части, отмена", () => {
  let fake: Ws;
  const install = (body: string) => {
    const e = join(store.dir, "env");
    mkdirSync(join(e, "bin"), { recursive: true });
    mkdirSync(join(e, "model"), { recursive: true });
    for (const f of ["config.json", "weights.safetensors"]) writeFileSync(join(e, "model", f), "");
    writeFileSync(join(e, "whisper.json"), JSON.stringify({ model: join(e, "model") }));
    writeFileSync(join(e, "bin", "python"), `#!/bin/bash\nout="\${@: -1}"; src="$4"\n${body}\n`);
    chmodSync(join(e, "bin", "python"), 0o755);
    fake = makeWs({ documentsEnv: e, transcriptDir: join(store.dir, "t") });
  };
  afterEach(() => fake?.cleanup());
  const segments = (n: number) => Array.from({ length: n }, (_, i) => [i * 30, `Фраза номер ${i}.`]);
  const answer = (n: number) =>
    `echo "Распознано"; cat > "$out" <<'J'\n${JSON.stringify({ duration: n * 30, language: "ru", segments: segments(n) })}\nJ`;

  it("распознаёт один раз на содержимое, читает по частям, показывает прогресс", async () => {
    install(answer(300));
    const a = await read(fake.file("a.mp3", "звук"), {}, fake);
    expect(a.content).toMatch(/^\[Звук a\.mp3, 2:30:00, язык: ru, строк: 300\./);
    expect(a.content).toContain("\n1\t[00:00] Фраза номер 0.\n");
    const next = Number(/Дальше: offset=(\d+)/.exec(a.content)?.[1]);
    expect(next).toBeGreaterThan(50);
    expect(fake.output.join("")).toContain("Распознано");
    expect(a.content.length).toBeLessThan(4000);

    writeFileSync(join(store.dir, "env", "bin", "python"), "#!/bin/bash\nexit 1\n");
    const b = await read(fake.file("копия.wav", "звук"), { offset: next }, fake);
    expect(b.content).toContain(`\n${next}\t[`);
    expect(await read(fake.file("b.mp3", "другой"), {}, fake)).toMatchObject({ isError: true });
    expect(await read(join(fake.dir, "a.mp3"), { offset: 301 }, fake)).toMatchObject({ isError: true });
    const [file = ""] = readdirSync(join(store.dir, "t"));
    expect(readdirSync(join(store.dir, "t"))).toHaveLength(1);
    expect(statSync(join(store.dir, "t", file)).mode & 0o777).toBe(0o600);
  });

  it("весь текст доступен bash; подложенная ссылка не уводит запись", async () => {
    install(answer(2));
    const path = fake.file("a.mp3", "x");
    const name = /TMPDIR\/(transcript-\w+\.txt)/.exec((await read(path, {}, fake)).content)?.[1] ?? "";
    const cat = await fake.run("bash", { command: `cat "$TMPDIR/${name}"` });
    expect(cat.content).toBe("exit=0\nФраза номер 0.\nФраза номер 1.");
    const victim = store.file("victim.txt", "цело");
    const copy = join(agentTemp("thr").temp, name);
    await fake.run("bash", { command: `rm "$TMPDIR/${name}"` });
    symlinkSync(victim, copy);
    expect((await read(path, {}, fake)).isError).toBeUndefined();
    expect(readFileSync(victim, "utf8")).toBe("цело");
    expect(readFileSync(copy, "utf8")).toContain("Фраза");
  });

  it("отмена убивает процесс и ничего не сохраняет", async () => {
    install(`echo $$; exec sleep 30`);
    const ac = new AbortController();
    const run = read(fake.file("a.mp3", "x"), {}, fake, { signal: ac.signal });
    await expect.poll(() => fake.output.join(""), { timeout: 5000 }).toMatch(/\d+/);
    ac.abort();
    await expect(run).rejects.toThrow();
    const pid = Number(fake.output.join("").trim());
    await expect
      .poll(() => execFileSync("ps", ["-ax", "-o", "pid="]).toString().split(/\s+/))
      .not.toContain(String(pid));
    expect(existsSync(join(store.dir, "t"))).toBe(false);
  });

  it.skipIf(!seatbelt)("песочница: наружу не пишет, чужое не читает, сети нет", async () => {
    install(
      `n=0; echo x > ${JSON.stringify(join(store.dir, "leak"))} 2>/dev/null && n=1
cat ${JSON.stringify(store.file("secret.txt", "s"))} >/dev/null 2>&1 && n=2
echo x > "$src" 2>/dev/null && n=4
/usr/bin/nc -z -G 2 1.1.1.1 443 2>/dev/null && n=3
echo "{\\"duration\\":1,\\"language\\":\\"ru\\",\\"segments\\":[[0,\\"итог $n\\"]]}" > "$out"`,
    );
    expect((await read(fake.file("a.mp3", "x"), {}, fake)).content).toContain("итог 0");
  });
});

describe.skipIf(!real || process.platform !== "darwin")("настоящий Whisper", () => {
  const ff = (...args: string[]) =>
    execFileSync(ffmpeg ?? "", ["-v", "error", "-y", ...args], { cwd: ws.dir });

  it("русская речь после долгой паузы: текст, время, без выдуманных фраз", async () => {
    const say = (name: string, text: string) => {
      const file = join(ws.dir, name);
      execFileSync("say", ["-v", "Milena", "--data-format=LEI16@22050", "-o", file, text]);
      return (statSync(file).size - 44) / 2 / 22050;
    };
    const first = say("1.wav", "Встречу перенесли на пятницу. Отчёт готовит Олег.");
    say("2.wav", "Следующая встреча во вторник, в десять утра.");
    // шум 45 с, фраза, тишина 30 с, другая фраза, тишина 30 с
    const graph = "[2:a]asplit[p][q];[0:a][1:a][p][3:a][q]concat=n=5:v=0:a=1";
    ff(
      ...["-f", "lavfi", "-i", "anoisesrc=a=0.001:r=22050:d=45", "-i", "1.wav"],
      ...["-f", "lavfi", "-i", "anullsrc=r=22050:cl=mono:d=30", "-i", "2.wav"],
      ...["-filter_complex", graph, "a.m4a"],
    );
    const r = await read(join(ws.dir, "a.m4a"));
    const rows = [...r.content.matchAll(/^\d+\t\[(\d+):(\d+)\] (.*)$/gm)];
    expect(r.content).toContain("язык: ru");
    expect(rows.map((x) => x[3])).toEqual([
      expect.stringMatching(/^Встречу перенесли на пятницу[.,] Отч[её]т готовит Олег\.$/i),
      expect.stringMatching(/^Следующая встреча во вторник, в (10|десять) утра\.$/),
    ]);
    const at = rows.map((x) => Number(x[1]) * 60 + Number(x[2]));
    expect(Math.abs((at[0] ?? 0) - 45)).toBeLessThan(2.5);
    expect(Math.abs((at[1] ?? 0) - (75 + first))).toBeLessThan(2.5);
  }, 90_000);

  it("тишина, ровный шум, файл без звука и битый файл", async () => {
    ff("-f", "lavfi", "-i", "anullsrc=d=5", "tish.wav");
    ff("-f", "lavfi", "-i", "anoisesrc=a=0.01:r=16000:d=20", "noise.wav");
    for (const f of ["tish.wav", "noise.wav"])
      expect((await read(join(ws.dir, f))).content).toContain("речи не слышно");
    ff("-f", "lavfi", "-i", "color=d=1:s=64x64", "-f", "mp4", "mute.m4a");
    expect((await read(join(ws.dir, "mute.m4a"))).content).toContain("нет звуковой дорожки");
    expect((await read(ws.file("junk.mp3", "junk"))).content).toContain("повреждён");
  }, 90_000);
});
