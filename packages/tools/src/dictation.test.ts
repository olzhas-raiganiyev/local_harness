import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { whisperModel } from "./audio.js";
import { Dictation, type DictationOptions } from "./dictation.js";
import { documentsProject, envPython } from "./documents.js";
import { defaultSandbox, noSandbox } from "./sandbox.js";

const env = join(documentsProject(), ".venv");
const real = process.platform === "darwin" && existsSync(envPython(env)) && whisperModel(env) !== null;
const seatbelt = defaultSandbox().kind === "seatbelt";

let dir: string;
let d: Dictation | undefined;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harness-dictation-"));
});
afterEach(async () => {
  d?.close();
  await expect.poll(() => d?.loaded ?? false).toBe(false);
  d = undefined;
  rmSync(dir, { recursive: true, force: true });
});
const make = (o: Partial<DictationOptions> = {}) => {
  d = new Dictation({ sandbox: noSandbox, documentsEnv: join(dir, "env"), ...o });
  return d;
};
const file = (name: string, text = "звук") => {
  writeFileSync(join(dir, name), text);
  return join(dir, name);
};
const alive = (pid: string) =>
  execFileSync("ps", ["-ax", "-o", "pid="]).toString().split(/\s+/).includes(pid);

/** Вместо Python — скрипт: проверяем, как ядро держит процесс, а не распознавание. `$q` — строка вопроса. */
describe("процесс с моделью", () => {
  const starts = () => readFileSync(join(dir, "starts"), "utf8").trim().split("\n");
  const install = (answer: string) => {
    const e = join(dir, "env");
    mkdirSync(join(e, "bin"), { recursive: true });
    mkdirSync(join(e, "model"), { recursive: true });
    for (const f of ["config.json", "weights.safetensors"]) writeFileSync(join(e, "model", f), "");
    writeFileSync(join(e, "whisper.json"), JSON.stringify({ model: join(e, "model") }));
    writeFileSync(
      join(e, "bin", "python"),
      `#!/bin/bash
echo $$ >> ${JSON.stringify(join(dir, "starts"))} 2>/dev/null
echo '{"ready":true}'
while IFS= read -r q; do
  id=$(sed 's/.*"id":\\([0-9]*\\).*/\\1/' <<<"$q"); audio=$(sed 's/.*"audio":"\\([^"]*\\)".*/\\1/' <<<"$q")
  ${answer}
done
`,
    );
    chmodSync(join(e, "bin", "python"), 0o755);
  };
  const echo = `echo "{\\"id\\":$id,\\"text\\":\\" $(cat "$audio") \\"}"`;

  it("не установлено — говорит, какой командой поставить, и ничего не запускает", async () => {
    make();
    expect(d?.prepare()).toMatchObject({ need: "audio", problem: expect.stringContaining("--audio") });
    expect(await d?.text(file("a.wav"))).toMatchObject({ need: "audio" });
    expect(d?.loaded).toBe(false);
  });

  it("готовится заранее, отвечает по одной записи, процесс один, копия записи не остаётся", async () => {
    install(`echo "$audio" >> ${JSON.stringify(join(dir, "copies"))}; ${echo}`);
    make();
    expect(d?.prepare()).toEqual({});
    expect(d?.prepare()).toEqual({});
    const said = await Promise.all([d?.text(file("1.wav", "раз")), d?.text(file("2.wav", "два"))]);
    expect(said).toEqual([{ text: "раз" }, { text: "два" }]);
    expect(starts()).toHaveLength(1);
    const copies = readFileSync(join(dir, "copies"), "utf8").trim().split("\n");
    expect(copies).toHaveLength(2);
    for (const c of copies) expect(existsSync(c)).toBe(false);
    expect(existsSync(join(dir, "1.wav"))).toBe(true);
  });

  it("без дела модель выгружается, а следующая запись загружает её снова", async () => {
    install(echo);
    make({ idleMs: 1500 });
    d?.prepare();
    await expect.poll(() => existsSync(join(dir, "starts")), { timeout: 1400 }).toBe(true);
    const [pid = ""] = starts();
    await expect.poll(() => d?.loaded, { timeout: 5000 }).toBe(false);
    expect(alive(pid)).toBe(false);
    expect(await d?.text(file("a.wav", "снова"))).toEqual({ text: "снова" });
    expect(starts()).toHaveLength(2);
  });

  it("пока распознаёт, не выгружается; закрытие демона останавливает его", async () => {
    install(`sleep 0.8; ${echo}`);
    make({ idleMs: 100 });
    expect(await d?.text(file("a.wav", "долго"))).toEqual({ text: "долго" });
    const waiting = d?.text(file("b.wav", "не успеет"));
    await expect.poll(() => starts().length).toBeGreaterThan(0);
    d?.close();
    expect(await waiting).toMatchObject({ problem: expect.stringContaining("остановилось") });
  });

  it("упал — причина словами, следующая запись работает", async () => {
    install(`if grep -q плохо "$audio"; then echo "MemoryError: мало места" >&2; exit 1; fi; ${echo}`);
    make();
    expect(await d?.text(file("a.wav", "плохо"))).toMatchObject({
      problem: expect.stringContaining("MemoryError: мало места"),
    });
    expect(await d?.text(file("b.wav", "хорошо"))).toEqual({ text: "хорошо" });
    expect(await d?.text(join(dir, "нет.wav"))).toEqual({ problem: "Запись не сохранилась." });
  });

  it.skipIf(!seatbelt)("песочница: чужое не читает, наружу не пишет, сети нет", async () => {
    install(`n=0; cat ${JSON.stringify(file("secret.txt"))} >/dev/null 2>&1 && n=1
  echo x > ${JSON.stringify(join(dir, "leak"))} 2>/dev/null && n=2
  /usr/bin/nc -z -G 2 1.1.1.1 443 2>/dev/null && n=3
  echo "{\\"id\\":$id,\\"text\\":\\"итог $n $(cat "$audio")\\"}"`);
    make({ sandbox: defaultSandbox() });
    expect(await d?.text(file("a.wav", "слышно"))).toEqual({ text: "итог 0 слышно" });
  });
});

describe.skipIf(!real)("настоящий Whisper", () => {
  const RATE = 16_000;
  const say = (text: string) => {
    const f = join(dir, "say.wav");
    execFileSync("say", ["-v", "Milena", `--data-format=LEI16@${RATE}`, "-o", f, text]);
    const wav = readFileSync(f);
    // у say перед звуком бывают лишние разделы
    return new Int16Array(new Uint8Array(wav.subarray(wav.indexOf("data") + 8)).buffer);
  };
  /** Полсекунды до фразы, две после; ровный тихий шум; щелчок мыши через секунду после фразы. */
  const wav = (name: string, voice: Int16Array, { click = false, noise = 30 } = {}) => {
    const pcm = new Int16Array(RATE / 2 + voice.length + 2 * RATE);
    pcm.set(voice, RATE / 2);
    for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] ?? 0) + Math.round((Math.random() - 0.5) * noise);
    if (click) pcm.fill(9000, RATE * 1.5 + voice.length, RATE * 1.5 + voice.length + 100);
    const head = Buffer.alloc(44);
    head.write("RIFF", 0);
    head.writeUInt32LE(36 + pcm.byteLength, 4);
    head.write("WAVEfmt ", 8);
    head.writeUInt32LE(16, 16);
    head.writeUInt16LE(1, 20);
    head.writeUInt16LE(1, 22);
    head.writeUInt32LE(RATE, 24);
    head.writeUInt32LE(RATE * 2, 28);
    head.writeUInt16LE(2, 32);
    head.writeUInt16LE(16, 34);
    head.write("data", 36);
    head.writeUInt32LE(pcm.byteLength, 40);
    writeFileSync(join(dir, name), Buffer.concat([head, Buffer.from(pcm.buffer)]));
    return join(dir, name);
  };
  const text = async (path: string, hint = "") => {
    const r = await d?.text(path, hint);
    if (!r || !("text" in r)) throw new Error(r?.problem);
    return r.text;
  };

  it("фраза, подсказка с названиями, короткое слово со щелчком, тишина", async () => {
    make({ documentsEnv: env, sandbox: defaultSandbox() });
    d?.prepare();
    expect(await text(wav("a.wav", say("Напиши письмо Анне, что встреча в четверг")))).toMatch(
      /^Напиши письмо Анне, что встреча в четверг\.?$/,
    );
    const hinted = wav("b.wav", say("Обнови README и сделай commit"));
    expect(await text(hinted, "README, commit, GitHub.")).toMatch(/README/);
    // сказанное вслух не принимаем за выдуманную концовку
    expect(await text(wav("c.wav", say("Напиши письмо Анне. Продолжение следует")))).toMatch(
      /Продолжение следует/i,
    );
    expect(await text(wav("d.wav", say("Да"), { click: true }))).toMatch(/^Да[.!]?$/);
    for (const click of [false, true])
      expect(await text(wav("e.wav", new Int16Array(RATE), { click }), "README, commit.")).toBe("");
    expect(statSync(join(dir, "a.wav")).size).toBeGreaterThan(44);
  }, 60_000);

  it("не WAV и другая частота — отказ словами, процесс жив", async () => {
    make({ documentsEnv: env, sandbox: defaultSandbox() });
    expect(await d?.text(file("junk.wav", "не звук"))).toEqual({ problem: "Запись повреждена." });
    const other = join(dir, "22.wav");
    execFileSync("say", ["-v", "Milena", "--data-format=LEI16@22050", "-o", other, "да"]);
    expect(await d?.text(other)).toMatchObject({ problem: expect.stringContaining("16 кГц") });
    expect(d?.loaded).toBe(true);
  }, 60_000);
});

/** Проверка чистой функции из transcribe.py: выдуманную концовку Whisper даёт редко, а здесь она готовая. */
it.skipIf(!real)("said: фраза после конца звука выпадает, сказанная остаётся", () => {
  const script = `
import json, sys
sys.path.insert(0, ${JSON.stringify(documentsProject())})
import numpy as np
from transcribe import said
rng = np.random.default_rng(1)
pcm = np.concatenate([rng.normal(0, 3000, 160000) * (np.sin(np.arange(160000) / 3000) ** 2), np.zeros(64000)]).astype(np.int16)
seg = lambda a, b, t: {"start": a, "end": b, "text": t}
rows = [seg(0, 9.4, "Потом обнови README."), seg(9.4, 9.9, " Да."), seg(9.8, 39.8, " Продолжение следует...")]
spoken = [seg(8.0, 9.9, " Продолжение следует.")]
print(json.dumps([[s["text"].strip() for s in said(pcm, r)] for r in (rows, spoken)]))
`;
  const out = execFileSync(envPython(env), ["-I", "-B", "-c", script], { encoding: "utf8" });
  expect(JSON.parse(out)).toEqual([["Потом обнови README.", "Да."], ["Продолжение следует."]]);
});
