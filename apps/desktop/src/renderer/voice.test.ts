import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { draftOf, drafts } from "./drafts.js";
import { type MicEvents, RATE } from "./mic.js";
import {
  insertSaid,
  LONG_S,
  loudness,
  recordTime,
  Voice,
  type VoiceBridge,
  type VoiceDeps,
  type VoiceState,
  wav,
} from "./voice.js";

const bridge = {
  start: vi.fn<VoiceBridge["start"]>(),
  keep: vi.fn<VoiceBridge["keep"]>(),
  text: vi.fn<VoiceBridge["text"]>(),
  file: vi.fn<VoiceBridge["file"]>(),
  settings: vi.fn<VoiceBridge["settings"]>(),
};
const info = vi.fn<VoiceDeps["info"]>();
const error = vi.fn<VoiceDeps["error"]>();
const stop = vi.fn<() => void>();
let on: MicEvents;
let now = 0;
let voice: Voice;
beforeEach(() => {
  vi.resetAllMocks();
  drafts.clear();
  now = 0;
  bridge.start.mockResolvedValue({});
  bridge.text.mockResolvedValue({ text: "Привет, как дела?" });
  bridge.file.mockResolvedValue("/tmp/Запись 10.15.wav");
  voice = new Voice({
    bridge,
    info,
    error,
    now: () => now,
    mic: async (events) => {
      on = events;
      return { stop };
    },
  });
});
afterEach(() => voice.drop());
const say = (seconds: number, level = 3000) => {
  for (let i = 0; i < seconds; i++) on.chunk(new Int16Array(RATE).fill(level));
};
const step = () => voice.get().step;
const field = () => ({ text: vi.fn<(s: string) => void>(), file: vi.fn<(p: string) => void>() });

it("короткая запись: текст — в поле своего чата, вместе с записью уходят чат и набранное", async () => {
  const f = field();
  voice.attach("thr_1", f);
  drafts.set("thr_1", { text: "Сравни Creed", files: [] });
  await voice.start("thr_1");
  expect(voice.get()).toEqual({ step: "recording", key: "thr_1", seconds: 0, levels: [] });
  expect([voice.step("thr_1"), voice.step("thr_2")]).toEqual(["recording", "idle"]);
  say(3);
  expect(voice.get()).toMatchObject({
    seconds: 3,
    levels: [expect.any(Number), expect.any(Number), expect.any(Number)],
  });
  voice.finish();
  expect([step(), stop.mock.calls.length]).toEqual(["working", 1]);
  await vi.waitFor(() => expect(step()).toBe("idle"));
  expect(f.text).toHaveBeenCalledExactlyOnceWith("Привет, как дела?");
  const [sound, chat, draft] = bridge.text.mock.calls[0] ?? [];
  expect([sound?.byteLength, chat, draft]).toEqual([44 + 3 * RATE * 2, "thr_1", "Сравни Creed"]);
});

it("ушли в другой чат — запись закончена, текст ждёт в черновике; новый чат — без id", async () => {
  const leave = voice.attach("new", field());
  drafts.set("new", { text: "Сначала", files: ["/a.pdf"] });
  await voice.start("new");
  say(1);
  leave();
  await vi.waitFor(() => expect(step()).toBe("idle"));
  expect(draftOf("new")).toEqual({ text: "Сначала Привет, как дела?", files: ["/a.pdf"] });
  expect(bridge.text.mock.calls[0]?.[1]).toBeNull();
});

it("Esc: короткая пропадает, о длинной сначала спрашиваем; файлом — во вложения", async () => {
  await voice.start("thr_1");
  say(5);
  voice.cancel();
  expect([step(), stop.mock.calls.length, bridge.text.mock.calls.length]).toEqual(["idle", 1, 0]);

  await voice.start("thr_1");
  say(LONG_S + 1);
  voice.cancel();
  expect(voice.get()).toEqual({ step: "asking", key: "thr_1", seconds: LONG_S + 1 });
  voice.cancel();
  expect(step()).toBe("asking");
  await voice.start("thr_2");
  expect(info).toHaveBeenCalledWith("Сначала закончи запись в другом чате");
  await voice.attachFile();
  expect(draftOf("thr_1").files).toEqual(["/tmp/Запись 10.15.wav"]);
  expect([step(), bridge.text.mock.calls.length]).toEqual(["idle", 0]);
});

it("не распознано — запись цела: можно повторить", async () => {
  const f = field();
  voice.attach("thr_1", f);
  bridge.text.mockResolvedValueOnce({ problem: "Распознавание остановилось." });
  bridge.text.mockRejectedValueOnce(
    new Error("Error invoking remote method 'harness:voice:text': Error: Запись повреждена."),
  );
  await voice.start("thr_1");
  say(2);
  voice.finish();
  const problem = () => (voice.get() as Extract<VoiceState, { step: "asking" }>).problem;
  await vi.waitFor(() => expect(problem()).toBe("Распознавание остановилось."));
  await voice.recognize();
  expect(problem()).toBe("Запись повреждена.");
  await voice.recognize();
  expect(f.text).toHaveBeenCalledOnce();
  expect(bridge.text.mock.calls.map((c) => c[0].byteLength)).toEqual(Array(3).fill(44 + 2 * RATE * 2));
});

it("отмена, пока включается или распознаёт: опоздавшее не всплывёт", async () => {
  const f = field();
  voice.attach("thr_1", f);
  const starting = voice.start("thr_1");
  expect(step()).toBe("starting");
  voice.cancel();
  await starting;
  expect(step()).toBe("idle");

  await voice.start("thr_1");
  say(1);
  voice.finish();
  voice.cancel();
  await new Promise((r) => setTimeout(r));
  expect([step(), f.text.mock.calls.length]).toEqual(["idle", 0]);
});

it("нет доступа, нет модели, микрофон молчит или отключился, речи нет", async () => {
  bridge.start.mockResolvedValueOnce({ problem: "macOS не даёт доступ", need: "permission" });
  await voice.start("a");
  expect(error).toHaveBeenLastCalledWith("macOS не даёт доступ", "permission");
  expect(step()).toBe("idle");

  await voice.start("a");
  say(2, 0);
  voice.finish();
  expect(error).toHaveBeenLastCalledWith(expect.stringContaining("не дал звука"), "permission");
  expect([step(), bridge.text.mock.calls.length]).toEqual(["idle", 0]);

  bridge.text.mockResolvedValueOnce({ text: "" });
  await voice.start("a");
  say(1);
  on.end();
  await vi.waitFor(() => expect(info).toHaveBeenLastCalledWith("Речи не слышно"));
  expect(draftOf("a").text).toBe("");
});

it("пока идёт запись, модель просят не выгружать раз в полминуты", async () => {
  await voice.start("a");
  for (let i = 0; i < 65; i++) {
    now += 1000;
    say(1);
  }
  expect(bridge.keep).toHaveBeenCalledTimes(2);
});

it("вставка: пробелы вокруг, выделенное заменяется, курсор после сказанного", () => {
  expect(insertSaid("", 0, 0, "Да.")).toEqual({ text: "Да.", caret: 3 });
  expect(insertSaid("Привет,мир", 7, 7, "весь")).toEqual({ text: "Привет, весь мир", caret: 12 });
  expect(insertSaid("Найди это и вот.", 6, 9, "цены")).toEqual({ text: "Найди цены и вот.", caret: 10 });
  expect(insertSaid("Строка\n", 7, 7, "ещё")).toEqual({ text: "Строка\nещё", caret: 10 });
  expect(insertSaid("Конец.", 5, 5, "дня")).toEqual({ text: "Конец дня.", caret: 9 });
});

it("WAV, время и громкость", () => {
  const b = new DataView(wav([new Int16Array([1, -2]), new Int16Array([3])]));
  const tag = (at: number, n: number) => new TextDecoder().decode(new Uint8Array(b.buffer, at, n));
  expect([tag(0, 4), tag(8, 8), tag(36, 4)]).toEqual(["RIFF", "WAVEfmt ", "data"]);
  // размер, частота, каналы, байты звука
  expect([b.getUint32(4, true), b.getUint32(24, true), b.getUint16(22, true), b.getUint32(40, true)]).toEqual(
    [42, 16_000, 1, 6],
  );
  expect([44, 46, 48].map((at) => b.getInt16(at, true))).toEqual([1, -2, 3]);
  expect([0, 7.9, 154, 3600].map(recordTime)).toEqual(["0:00", "0:07", "2:34", "1:00:00"]);
  expect([loudness(0), loudness(1)]).toEqual([0, 1]);
  expect(loudness(0.05)).toBeGreaterThan(0.5);
});
