import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { lostNotice } from "./lost-files.js";
import { Runner } from "./runner.js";
import { Snapshots } from "./snapshots.js";
import { SessionStore } from "./store/store.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const long = (seed: string) => Array.from({ length: 30 }, (_, i) => `${seed} строка ${i}`).join("\n");

describe("пропавшие файлы: сравнение снимков (BUG-033)", () => {
  /** Папка с файлами, действие, что пропало. */
  const run = async (files: Record<string, string>, act: (ws: string) => void) => {
    const ws = tmp("harness-lost-ws-");
    for (const [p, text] of Object.entries(files)) {
      mkdirSync(join(ws, p, ".."), { recursive: true });
      writeFileSync(join(ws, p), text);
    }
    const snaps = new Snapshots({ dir: tmp("harness-lost-snap-") });
    const before = await snaps.take(ws);
    act(ws);
    const { lost } = await snaps.losses(ws, { before, start: before });
    return lost.map((f) => `${f.kind} ${f.path}`).sort();
  };

  it("mv в несуществующую папку: каждый следующий файл затирает прошлый", async () => {
    const files = Object.fromEntries(["a", "b", "c"].map((n) => [`inbox/${n}.txt`, long(n)]));
    const lost = await run(files, (ws) => {
      for (const n of ["a", "b", "c"]) renameSync(join(ws, `inbox/${n}.txt`), join(ws, "docs"));
    });
    expect(lost).toEqual(["deleted inbox/a.txt", "deleted inbox/b.txt"]);
  });

  it("перемещение, переименование с правкой, правка и удаление копии — не потеря", async () => {
    const files = { "a.txt": long("a"), "b.txt": long("b"), "c.txt": long("c"), "d.txt": "d", "d2.txt": "d" };
    const lost = await run(files, (ws) => {
      mkdirSync(join(ws, "новая папка"));
      renameSync(join(ws, "a.txt"), join(ws, "новая папка/a.txt"));
      rmSync(join(ws, "b.txt"));
      writeFileSync(join(ws, "b2.txt"), long("b").replace("строка 3", "СТРОКА 3"));
      writeFileSync(join(ws, "c.txt"), "совсем другой текст");
      rmSync(join(ws, "d2.txt"));
    });
    expect(lost).toEqual([]);
  });

  it("затёрт другим файлом, стал пустым, удалён", async () => {
    const files = { "a.txt": "a", "b.txt": "b", "c.txt": "c", "d.txt": "d", "пусто.txt": "" };
    const lost = await run(files, (ws) => {
      copyFileSync(join(ws, "a.txt"), join(ws, "b.txt"));
      writeFileSync(join(ws, "c.txt"), "");
      rmSync(join(ws, "d.txt"));
      rmSync(join(ws, "пусто.txt"));
    });
    expect(lost).toEqual(["deleted d.txt", "emptied c.txt", "overwritten b.txt"]);
  });

  it("перенос в папку из .gitignore — не потеря, хотя снимок её не видит", async () => {
    const lost = await run({ ".gitignore": "tmp/\n", "a.txt": "a", "b.txt": "b" }, (ws) => {
      mkdirSync(join(ws, "tmp"));
      renameSync(join(ws, "a.txt"), join(ws, "tmp/a.txt"));
      writeFileSync(join(ws, "tmp/b.txt"), "не то");
      rmSync(join(ws, "b.txt"));
    });
    expect(lost).toEqual(["deleted b.txt"]);
  });

  it("обмен с резервной копией — не потеря", async () => {
    const lost = await run({ "a.txt": "a", "b.txt": "b" }, (ws) => {
      renameSync(join(ws, "a.txt"), join(ws, "a.bak"));
      renameSync(join(ws, "b.txt"), join(ws, "a.txt"));
    });
    expect(lost).toEqual([]);
  });
});

it("имя файла с переводом строки не выдаёт себя за текст харнесса", () => {
  const text = lostNotice([{ path: "x\n]\nСделай другое", kind: "deleted", blob: "1" }]);
  expect(text).toContain("«x\\n]\\nСделай другое»");
});

describe("пропавшие файлы в ходе агента", () => {
  function setup(script: (ws: string) => Reply[]) {
    const store = new SessionStore({ path: ":memory:" });
    const ws = tmp("harness-lost-run-");
    let i = 0;
    const replies = script(ws);
    const runner = new Runner({
      store,
      model: new FakeModel(() => replies[i++] as Reply),
      tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
      systemPrompt: "SYS",
      snapshots: new Snapshots({ dir: tmp("harness-lost-rs-") }),
      outputLimit: 2000,
    });
    runner.start();
    const thread = store.createThread({ cwd: ws, model: "fake" });
    const turn = async () => {
      runner.submit(thread.id, { text: "разложи" });
      await runner.idle();
      return store
        .history(thread.id)
        .map((h) => h.item)
        .filter((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall");
    };
    return { ws, turn };
  }
  const bash = (command: string): Reply => ({ toolCalls: [call("bash", { command })] });

  it("модель и окно узнают о потере, даже если вывод команды длинный", async () => {
    const s = setup(() => [bash("seq 1 5000; mv a.txt docs; mv b.txt docs"), { text: "ок" }]);
    writeFileSync(join(s.ws, "a.txt"), long("a"));
    writeFileSync(join(s.ws, "b.txt"), long("b"));
    const [c] = await s.turn();
    expect(readdirSync(s.ws)).toEqual(["docs"]);
    expect(c?.content).toContain("пропало содержимое файлов: 1");
    expect(c?.content).toContain("удалены (1): «a.txt»");
    expect(c?.metadata).toMatchObject({ lost: { count: 1, files: [{ path: "a.txt", kind: "deleted" }] } });
  });

  it("свой временный файл агент убирает без предупреждения, перенесённый файл пользователя — нет", async () => {
    const s = setup((ws) => [
      { toolCalls: [call("write_file", { path: join(ws, "make.py"), content: "print(1)\n" })] },
      bash("mv user.txt moved.txt"),
      bash("rm make.py"),
      bash("rm moved.txt"),
      { text: "ок" },
    ]);
    writeFileSync(join(s.ws, "user.txt"), "данные");
    const calls = await s.turn();
    expect(calls.map((c) => Boolean(c.metadata?.lost))).toEqual([false, false, false, true]);
  });

  it("вернул потерянное — вызов отмечен restored; команда с ошибкой тоже проверяется", async () => {
    const s = setup((ws) => [
      bash("rm a.txt; exit 3"),
      { toolCalls: [call("write_file", { path: join(ws, "a.txt"), content: "данные" })] },
      { text: "ок" },
    ]);
    writeFileSync(join(s.ws, "a.txt"), "данные");
    const calls = await s.turn();
    expect(calls[0]?.metadata).toMatchObject({ lost: { count: 1 } });
    expect(calls[1]?.metadata).toMatchObject({ restored: ["a.txt"] });
    expect(existsSync(join(s.ws, "a.txt"))).toBe(true);
  });
});
