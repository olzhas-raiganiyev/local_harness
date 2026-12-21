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

function setup(script: (i: number) => Reply, opts: { snapshots?: boolean } = {}) {
  const store = new SessionStore({ path: ":memory:" });
  const ws = tmp("harness-rw-ws-");
  const snapshots = new Snapshots({ dir: tmp("harness-rw-snap-") });
  let i = 0;
  const runner = new Runner({
    store,
    model: new FakeModel(() => script(i++)),
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
    systemPrompt: "SYS",
    ...(opts.snapshots !== false ? { snapshots } : {}),
  });
  runner.start();
  const thread = store.createThread({ cwd: ws, model: "fake" });
  const turn = async (text: string) => {
    runner.submit(thread.id, { text });
    await runner.idle();
  };
  const items = (threadId = thread.id) => store.history(threadId).map((h) => h.item);
  const users = (threadId = thread.id) =>
    items(threadId).filter((x): x is Extract<Item, { type: "userMessage" }> => x.type === "userMessage");
  return { store, runner, thread, ws, snapshots, turn, items, users };
}

/** Ход: записать файл, ответить. */
const writes = (path: string, content: string): Reply[] => [
  { toolCalls: [call("write_file", { path, content })] },
  { text: "готово" },
];

describe("Rewind и fork (P2-05)", () => {
  it("снимок до хода и перед изменяющим вызовом; чтение — без снимка", async () => {
    let s!: ReturnType<typeof setup>;
    const script: Reply[] = [
      { toolCalls: [call("read_file", { path: "/nope" })] },
      { toolCalls: [call("write_file", { path: "PLACEHOLDER", content: "x" })] },
      { text: "ок" },
    ];
    s = setup((i) => {
      const r = script[i] as Reply;
      if (i === 1) return { toolCalls: [call("write_file", { path: join(s.ws, "a.txt"), content: "x" })] };
      return r;
    });
    await s.turn("сделай");
    const snaps = s.items().filter((x) => x.type === "snapshot");
    expect(snaps.map((x) => x.type === "snapshot" && x.reason)).toEqual(["turn", "tool"]);
    const write = s.items().find((x) => x.type === "toolCall" && x.tool === "write_file");
    expect(snaps[1]?.type === "snapshot" && snaps[1].beforeItemId).toBe(write?.id);
    // снимки в промпт не идут
    expect(
      buildMessages("SYS", s.store.history(s.thread.id)).some((m) => String(m.content).includes("snapshot")),
    ).toBe(false);
  });

  it("откат к сообщению: файлы до хода, история без хода, текст сообщения возвращается", async () => {
    let s!: ReturnType<typeof setup>;
    const plan = (): Reply[] => [
      ...writes(join(s.ws, "a.txt"), "версия 1\n"),
      ...writes(join(s.ws, "a.txt"), "версия 2\n"),
      { toolCalls: [call("bash", { command: `rm a.txt && echo новый > b.txt` })] },
      { text: "удалил" },
    ];
    let script: Reply[] = [];
    s = setup((i) => script[i] as Reply);
    script = plan();
    writeFileSync(join(s.ws, "keep.txt"), "исходный\n");
    await s.turn("первый");
    await s.turn("второй");
    await s.turn("третий");
    expect(existsSync(join(s.ws, "a.txt"))).toBe(false);
    expect(readFileSync(join(s.ws, "b.txt"), "utf8")).toBe("новый\n");

    const second = s.users()[1] as Extract<Item, { type: "userMessage" }>;
    const r = await s.runner.rewind(s.thread.id, second.id);
    expect(r).toMatchObject({ filesRestored: true, text: "второй" });
    expect(readFileSync(join(s.ws, "a.txt"), "utf8")).toBe("версия 1\n");
    expect(existsSync(join(s.ws, "b.txt"))).toBe(false);
    expect(readFileSync(join(s.ws, "keep.txt"), "utf8")).toBe("исходный\n");
    expect(s.users().map((u) => u.text)).toEqual(["первый"]);
    expect(s.store.listTurns(s.thread.id)).toHaveLength(1);
    // журнал не переписан: событие обрезки на месте
    const evs = s.store.eventsAfter(s.thread.id, 0);
    expect(evs.at(-1)).toMatchObject({ type: "thread/rewound", itemId: second.id });

    // отмена отката: резервный снимок
    await s.snapshots.restore(s.ws, r.backup as string);
    expect(readFileSync(join(s.ws, "b.txt"), "utf8")).toBe("новый\n");
  });

  it("откат к вызову внутри хода: эффекты более ранних вызовов того же шага остаются", async () => {
    let script: Reply[] = [];
    const s = setup((i) => script[i] as Reply);
    script = [
      {
        toolCalls: [
          call("write_file", { path: join(s.ws, "one.txt"), content: "1" }),
          call("read_file", { path: join(s.ws, "one.txt") }),
          call("write_file", { path: join(s.ws, "two.txt"), content: "2" }),
        ],
      },
      { text: "ок" },
    ];
    await s.turn("пиши");
    const calls = s.items().filter((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall");
    // откат к read_file (не изменяющий): one.txt остаётся, two.txt — нет
    const r = await s.runner.rewind(s.thread.id, calls[1]?.id as string);
    expect(r.filesRestored).toBe(true);
    expect(existsSync(join(s.ws, "one.txt"))).toBe(true);
    expect(existsSync(join(s.ws, "two.txt"))).toBe(false);
    expect(s.items().filter((x) => x.type === "toolCall")).toHaveLength(1);
  });

  it("files: false — только история; без снимков — предупреждение не нужно, файлы не трогаются", async () => {
    let script: Reply[] = [];
    const s = setup((i) => script[i] as Reply, { snapshots: false });
    script = writes(join(s.ws, "a.txt"), "x");
    await s.turn("пиши");
    const r = await s.runner.rewind(s.thread.id, s.users()[0]?.id as string);
    expect(r.filesRestored).toBe(false);
    expect(existsSync(join(s.ws, "a.txt"))).toBe(true);
    expect(s.items()).toHaveLength(0);
  });

  it("fork: копия истории до элемента, ссылки пересчитаны, исходный тред не меняется", async () => {
    let script: Reply[] = [];
    const s = setup((i) => script[i] as Reply);
    script = [...writes(join(s.ws, "a.txt"), "1"), ...writes(join(s.ws, "b.txt"), "2")];
    await s.turn("первый");
    await s.turn("второй");
    const before = JSON.stringify(s.store.history(s.thread.id));
    const beforeEvents = s.store.lastSeq(s.thread.id);

    const second = s.users()[1] as Extract<Item, { type: "userMessage" }>;
    const forked = s.runner.fork(s.thread.id, second.id);
    expect(forked.forkedFrom).toEqual({ threadId: s.thread.id, itemId: second.id });
    expect(forked.cwd).toBe(s.thread.cwd);
    expect(s.users(forked.id).map((u) => u.text)).toEqual(["первый"]);
    // новые id; ссылки снимков указывают на элементы копии
    const copy = s.items(forked.id);
    const origIds = new Set(s.items().map((x) => x.id));
    expect(copy.every((x) => !origIds.has(x.id) && x.threadId === forked.id)).toBe(true);
    const copyIds = new Set(copy.map((x) => x.id));
    for (const x of copy) if (x.type === "snapshot") expect(copyIds.has(x.beforeItemId)).toBe(true);
    // исходник цел, в том числе журнал
    expect(JSON.stringify(s.store.history(s.thread.id))).toBe(before);
    expect(s.store.lastSeq(s.thread.id)).toBe(beforeEvents);
    // в ветке можно работать дальше, и откат в ней не задевает исходник
    script = [...script, ...writes(join(s.ws, "c.txt"), "3")];
    s.runner.submit(forked.id, { text: "в ветке" });
    await s.runner.idle();
    expect(s.users(forked.id).map((u) => u.text)).toEqual(["первый", "в ветке"]);
    expect(JSON.stringify(s.store.history(s.thread.id))).toBe(before);
    // fork без элемента — вся история
    expect(s.users(s.runner.fork(s.thread.id).id)).toHaveLength(2);
  });

  it("откат запрещён во время хода и при ходе в очереди", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const s = setup(() => ({ text: "ок" }));
    await s.turn("первый");
    const first = s.users()[0]?.id as string;
    // ход «висит» на модели
    const slow = new FakeModel([{ text: "поздно", waitFor: gate }]);
    const r2 = new Runner({
      store: s.store,
      model: slow,
      tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
      systemPrompt: "S",
    });
    r2.start();
    r2.submit(s.thread.id, { text: "второй" });
    await new Promise((r) => setTimeout(r, 20));
    await expect(r2.rewind(s.thread.id, first)).rejects.toThrow(/идёт ход/);
    release();
    await r2.idle();
  });
});
