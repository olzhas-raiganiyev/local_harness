import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcClient } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { MEMORY, MemoryStore } from "./memory.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";
import { SKILL_MANAGE, SkillStore } from "./skills.js";
import { SessionStore } from "./store/store.js";

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-memui-"));
  dir = join(root, "memory");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const file = (name = "USER.md") => readFileSync(join(dir, name), "utf8");

describe("отмена и ручная правка памяти", () => {
  let store: SessionStore;
  let m: MemoryStore;
  beforeEach(() => {
    store = new SessionStore({ path: ":memory:" });
    m = new MemoryStore({ dir }, store);
  });
  afterEach(() => store.close());
  const add = (text: string) => m.apply({ action: "add", target: "user", text }).change as number;

  it("последняя правка — файл байт в байт; первая — файла снова нет; дважды нельзя", () => {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "USER.md"), "# Мои\n\n* А\n\n");
    const b = add("Б");
    m.undo(b);
    expect(file()).toBe("# Мои\n\n* А\n\n");
    expect(() => m.undo(b)).toThrow("уже отменена");
    expect(store.isMemoryChangeUndone(b)).toBe(true);

    const c = m.apply({ action: "add", target: "memory", text: "В" }).change as number;
    m.undo(c);
    expect(existsSync(join(dir, "MEMORY.md"))).toBe(false);
  });

  it("не последняя — убирается только она, поздние записи целы", () => {
    const a = add("А");
    const b = m.apply({ action: "replace", target: "user", old_text: "А", text: "А2" }).change as number;
    const c = add("В");
    add("Г");
    m.undo(c);
    expect(file()).toBe("- А2\n- Г\n");
    m.undo(b);
    expect(file()).toBe("- А\n- Г\n");
    const r = m.apply({ action: "remove", target: "user", old_text: "А" }).change as number;
    add("Д");
    m.undo(r);
    expect(file()).toBe("- Г\n- Д\n- А\n");
    m.undo(a);
    expect(file()).toBe("- Г\n- Д\n");
  });

  it("запись потом изменили или вернули — отказ, файл и журнал не тронуты", () => {
    const a = add("А");
    m.apply({ action: "replace", target: "user", old_text: "А", text: "Б" });
    const n = store.memoryLogIn([dir]).length;
    expect(() => m.undo(a)).toThrow("потом изменили");
    const r = m.apply({ action: "remove", target: "user", old_text: "Б" }).change as number;
    add("Б");
    expect(() => m.undo(r)).toThrow("потом изменили");
    expect(file()).toBe("- Б\n");
    expect(store.memoryLogIn([dir])).toHaveLength(n + 2);
    expect(() => m.undo(999)).toThrow("нет правки");
  });

  it("откат к состоянию до отмены снимает отметку: запись снова можно отменить", () => {
    const a = add("А");
    m.undo(a);
    m.revertTo(a);
    expect(file()).toBe("- А\n");
    expect(store.isMemoryChangeUndone(a)).toBe(false);
    m.undo(a);
    const last = store.memoryLogIn([dir], 1)[0]?.id as number;
    add("Б");
    m.revertTo(last);
    expect(store.isMemoryChangeUndone(a)).toBe(true);
  });

  it("правка вручную: журнал, конфликт, лимит", () => {
    const small = new MemoryStore({ dir, limits: { user: 10 } }, store);
    add("А");
    const base = small.text("user");
    small.edit("user", "- А\n- Б\n\n\n", base);
    expect(file()).toBe("- А\n- Б\n");
    expect(store.memoryLogIn([dir], 1)[0]).toMatchObject({ action: "edit", source: "user" });
    expect(() => small.edit("user", "- В", base)).toThrow("успела измениться");
    expect(() => small.edit("user", `- ${"д".repeat(11)}`, small.text("user"))).toThrow("Слишком длинно");
    // разросшийся файл сокращать можно
    writeFileSync(join(dir, "USER.md"), `- ${"д".repeat(30)}\n`);
    small.edit("user", `- ${"д".repeat(20)}`, small.text("user"));
    expect(small.read("user").used).toBe(20);
    small.edit("user", " \n", small.text("user"));
    expect(file()).toBe("");
  });

  it("навык: отмена создания убирает папку, отмена правки — только последней", () => {
    const s = new SkillStore({ dir: join(root, "skills") }, store);
    const create = { action: "create", name: "rel", description: "Выпуск", content: "# Шаги\n1. раз" };
    const c = s.manage(create, root).change as number;
    const p = s.manage({ action: "patch", name: "rel", old_text: "раз", new_text: "два" }, root)
      .change as number;
    expect(p).toBeGreaterThan(c);
    expect(() => s.undo(c)).toThrow("потом изменили");
    s.undo(p);
    s.undo(c);
    expect(existsSync(join(root, "skills", "rel"))).toBe(false);
    // память и навыки не отменяют чужое
    const a = add("А");
    expect(() => s.undo(a)).toThrow("нет правки");
  });

  it("журнал папок: соседняя папка с тем же началом имени не попадает", () => {
    add("А");
    new MemoryStore({ dir: `${dir}-other` }, store).apply({
      action: "add",
      target: "user",
      text: "Б",
    });
    expect(store.memoryLogIn([dir]).map((e) => e.entryAfter)).toEqual(["А"]);
    expect(store.memoryLogIn([])).toEqual([]);
  });
});

describe("методы memory/* и skills/list", () => {
  async function setup(script: (i: number) => Reply, on = true) {
    const h = await openHarness({
      baseUrl: "http://127.0.0.1:9/v1",
      dbPath: ":memory:",
      model: "fake",
      client: new FakeModel((_r, i) => script(i)),
      toolHost: createToolHost({ sandbox: noSandbox, fileWorker: false }),
      instructions: false,
      ...(on ? { memory: { dir }, skills: { dir: join(root, "skills") } } : {}),
    });
    h.runner.start();
    const server = new RpcServer(h, new ApprovalBroker());
    const pair = memoryPair();
    server.connect(pair.server);
    return { h, client: new RpcClient(pair.client, { timeoutMs: 10_000 }) };
  }

  it("запись агента → журнал с тредом и ходом → отмена → файл как был", async () => {
    const { h, client } = await setup((i) =>
      i === 0
        ? {
            toolCalls: [
              call(MEMORY, { action: "add", target: "user", text: "Любит чай" }),
              call(SKILL_MANAGE, {
                action: "create",
                name: "tea",
                description: "Чай",
                content: "# Шаги\n1. вода",
              }),
            ],
          }
        : { text: "ок" },
    );
    const { thread } = await client.request("thread/start", { cwd: root, title: "Чай" });
    const { turnId } = await client.request("turn/start", { threadId: thread.id, text: "запомни" });
    await h.runner.idle();

    const { entries } = await client.request("memory/log", {});
    expect(entries.map((e) => [e.kind, e.name, e.undone])).toEqual([
      ["skill", "tea", false],
      ["user", "USER.md", false],
    ]);
    const e = entries[1];
    expect(e).toMatchObject({
      after: "Любит чай",
      threadId: thread.id,
      threadTitle: "Чай",
      turnId,
      source: "agent",
    });
    const read = await client.request("memory/read", {});
    expect(read.files[0]).toMatchObject({ target: "user", text: "- Любит чай\n", used: 9 });
    const skills = await client.request("skills/list", { cwd: root });
    expect(skills.skills).toHaveLength(1);
    expect(skills.skills[0]).toMatchObject({ name: "tea", source: "user" });
    expect(skills.skills[0]?.body).toContain("1. вода");
    expect(skills.skills[0]?.body.startsWith("Навык")).toBe(false);

    const id = e?.id as number;
    await client.request("memory/undo", { id });
    expect(existsSync(join(dir, "USER.md"))).toBe(false);
    expect((await client.request("memory/log", { id })).entries[0]?.undone).toBe(true);
    await expect(client.request("memory/undo", { id })).rejects.toThrow("уже отменена");
    await expect(client.request("memory/undo", { id: 77 })).rejects.toThrow("нет правки");
    await client.request("memory/undo", { id: entries[0]?.id as number });
    expect((await client.request("skills/list", {})).skills).toEqual([]);

    const base = "";
    const w = await client.request("memory/write", { target: "memory", text: "- Факт", base });
    expect(w.file.text).toBe("- Факт\n");
    await expect(client.request("memory/write", { target: "memory", text: "x", base })).rejects.toThrow(
      "успела измениться",
    );
    expect((await client.request("memory/revert", { id: 0 })).changed).toEqual([join(dir, "MEMORY.md")]);
    expect((await client.request("memory/read", {})).files.map((f) => f.used)).toEqual([0, 0]);
    await h.close();
  });

  it("всё выключено — пустые ответы, запись отклонена", async () => {
    const { h, client } = await setup(() => ({ text: "ок" }), false);
    expect(await client.request("memory/read", {})).toEqual({ enabled: false, files: [] });
    expect(await client.request("memory/log", {})).toEqual({ entries: [] });
    expect(await client.request("skills/list", {})).toEqual({ enabled: false, skills: [] });
    await expect(client.request("memory/write", { target: "user", text: "x", base: "" })).rejects.toThrow(
      "выключена",
    );
    await h.close();
  });
});
