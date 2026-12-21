import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { buildMessages } from "./history.js";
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

function setup() {
  const store = new SessionStore({ path: ":memory:" });
  const ws = tmp("harness-rv-ws-");
  const snapshots = new Snapshots({ dir: tmp("harness-rv-snap-") });
  let script: Reply[] = [];
  let i = 0;
  const runner = new Runner({
    store,
    model: new FakeModel(() => script[i++] as Reply),
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
    systemPrompt: "SYS",
    snapshots,
  });
  runner.start();
  const thread = store.createThread({ cwd: ws, model: "fake" });
  const turn = async (text: string, replies: Reply[]) => {
    script = [...script, ...replies];
    const { turnId } = runner.submit(thread.id, { text });
    await runner.idle();
    return turnId;
  };
  const read = (rel: string) => readFileSync(join(ws, rel), "utf8");
  return { store, runner, thread, ws, turn, read, snapshots };
}

describe("review: diff хода и откат (P2-06)", () => {
  it("diff хода: добавлен, изменён, удалён, бинарный; последний ход — до текущей папки", async () => {
    const s = setup();
    writeFileSync(join(s.ws, "a.txt"), "строка 1\nстрока 2\n");
    writeFileSync(join(s.ws, "old.txt"), "уйдёт\n");
    writeFileSync(join(s.ws, "img.bin"), Buffer.from([0, 1, 2]));
    const t1 = await s.turn("правь", [
      {
        toolCalls: [
          call("edit_file", { path: join(s.ws, "a.txt"), old_text: "строка 2", new_text: "строка два" }),
          call("write_file", { path: join(s.ws, "new/b.txt"), content: "новый\n" }),
          call("bash", { command: "rm old.txt && printf '\\x00\\x09' > img.bin" }),
        ],
      },
      { text: "ок" },
    ]);
    const r = await s.runner.review(s.thread.id, t1);
    expect(r.latest).toBe(true);
    const by = Object.fromEntries(r.files.map((f) => [f.path, f]));
    expect(Object.keys(by).sort()).toEqual(["a.txt", "img.bin", "new/b.txt", "old.txt"]);
    expect(by["a.txt"]).toMatchObject({ status: "modified", additions: 1, deletions: 1, binary: false });
    expect(by["a.txt"]?.diff).toMatch(/^@@ .*\n строка 1\n-строка 2\n\+строка два\n$/);
    expect(by["new/b.txt"]).toMatchObject({ status: "added", additions: 1 });
    expect(by["old.txt"]).toMatchObject({ status: "deleted", deletions: 1 });
    expect(by["img.bin"]).toMatchObject({ binary: true });
    expect(by["img.bin"]?.diff).toBeUndefined();
  });

  it("откат файла: файл как до хода, остальное на месте; модель узнаёт об откате", async () => {
    const s = setup();
    writeFileSync(join(s.ws, "a.txt"), "до\n");
    const t1 = await s.turn("правь", [
      {
        toolCalls: [
          call("write_file", { path: join(s.ws, "a.txt"), content: "после\n" }),
          call("write_file", { path: join(s.ws, "b.txt"), content: "b\n" }),
        ],
      },
      { text: "ок" },
    ]);
    const r = await s.runner.revert(s.thread.id, t1, ["a.txt"]);
    expect(r.reverted).toEqual(["a.txt"]);
    expect(s.read("a.txt")).toBe("до\n");
    expect(s.read("b.txt")).toBe("b\n");
    const rv = s.store
      .history(s.thread.id)
      .map((e) => e.item)
      .find((x): x is Extract<Item, { type: "revert" }> => x.type === "revert");
    expect(rv).toMatchObject({ scope: "file", paths: ["a.txt"], turnId: t1 });
    const prompt = buildMessages("SYS", s.store.history(s.thread.id));
    expect(prompt.at(-1)).toMatchObject({ role: "user" });
    expect(String(prompt.at(-1)?.content)).toMatch(/откатил изменения в файлах: a\.txt/);
    // review после отката: ход теперь меняет только b.txt
    expect((await s.runner.review(s.thread.id, t1)).files.map((f) => f.path)).toEqual(["b.txt"]);
    // отмена отката — резервный снимок
    await s.snapshots.restore(s.ws, r.backup);
    expect(s.read("a.txt")).toBe("после\n");
  });

  it("откат хода: все файлы хода, новые удаляются; старый ход — diff до следующего хода", async () => {
    const s = setup();
    writeFileSync(join(s.ws, "a.txt"), "0\n");
    const t1 = await s.turn("первый", [
      {
        toolCalls: [
          call("write_file", { path: join(s.ws, "a.txt"), content: "1\n" }),
          call("write_file", { path: join(s.ws, "dir/new.txt"), content: "n\n" }),
        ],
      },
      { text: "ок" },
    ]);
    const t2 = await s.turn("второй", [
      { toolCalls: [call("write_file", { path: join(s.ws, "c.txt"), content: "c\n" })] },
      { text: "ок" },
    ]);
    const r1 = await s.runner.review(s.thread.id, t1);
    expect(r1.latest).toBe(false);
    expect(r1.files.map((f) => f.path).sort()).toEqual(["a.txt", "dir/new.txt"]); // c.txt — не этот ход
    expect((await s.runner.review(s.thread.id, t2)).files.map((f) => f.path)).toEqual(["c.txt"]);

    const r = await s.runner.revert(s.thread.id, t1);
    expect(r.reverted.sort()).toEqual(["a.txt", "dir/new.txt"]);
    expect(s.read("a.txt")).toBe("0\n");
    expect(existsSync(join(s.ws, "dir"))).toBe(false);
    expect(s.read("c.txt")).toBe("c\n"); // изменения второго хода не тронуты
  });

  it("ошибки: путь, который ход не менял; ход без снимка", async () => {
    const s = setup();
    const t1 = await s.turn("x", [
      { toolCalls: [call("write_file", { path: join(s.ws, "a.txt"), content: "1" })] },
      { text: "ок" },
    ]);
    await expect(s.runner.revert(s.thread.id, t1, ["../etc/passwd"])).rejects.toThrow(/Ход не менял/);
    await expect(s.runner.review(s.thread.id, "turn_nope")).rejects.toThrow(/нет снимка/);
  });
});
