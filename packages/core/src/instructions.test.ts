import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest } from "@harness/model";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FakeModel, makeTools } from "./__tests__/fakes.js";
import { buildMessages } from "./history.js";
import {
  CONTEXT_HEADER,
  discoverInstructions,
  environmentContext,
  instructionDirs,
  readInstructionSource,
  renderUpdate,
  SNAPSHOT_HEADER,
  sha256,
  UPDATE_HEADER,
} from "./instructions.js";
import { Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "harness-instr-")));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (rel: string, text: string) => {
  const p = join(root, rel);
  mkdirSync(join(p, ".."), { recursive: true });
  writeFileSync(p, text);
  return p;
};

describe("поиск инструкций", () => {
  it("вне git — только рабочая папка, родители не подмешиваются", () => {
    write("AGENTS.md", "родитель");
    const cwd = join(root, "app");
    mkdirSync(cwd);
    expect(instructionDirs(cwd)).toEqual([cwd]);
    expect(discoverInstructions(cwd, { global: null })).toEqual([]);
  });

  it("в git — от корня к рабочей папке; в каждой папке AGENTS.md, иначе CLAUDE.md", () => {
    mkdirSync(join(root, ".git"));
    const a = write("AGENTS.md", "корень");
    write("CLAUDE.md", "не берётся: есть AGENTS.md");
    const c = write("pkg/CLAUDE.md", "пакет");
    const cwd = join(root, "pkg", "src");
    mkdirSync(cwd);
    const files = discoverInstructions(cwd, { global: null });
    expect(files.map((f) => f.path)).toEqual([a, c]);
    expect(files[0]?.sha256).toBe(sha256("корень"));
  });

  it("глобальный файл — первым; обрезка длинного файла по лимиту", () => {
    const g = write("global/AGENTS.md", "глобальное");
    write("AGENTS.md", "x".repeat(100));
    const files = discoverInstructions(root, { global: g, maxFileChars: 10 });
    expect(files.map((f) => f.path)).toEqual([g, join(root, "AGENTS.md")]);
    expect(files[1]?.truncated).toBe(true);
    expect(files[1]?.content.startsWith("x".repeat(10))).toBe(true);
    expect(files[1]?.sha256).toBe(sha256("x".repeat(100)));
  });

  it("окружение: ОС, дата, папка, ветка git", () => {
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, ".git", "HEAD"), "ref: refs/heads/feature/x\n");
    const env = environmentContext(root, new Date("2026-12-20T10:00:00Z"));
    expect(env).toContain("2026-12-20");
    expect(env).toContain(`Рабочая папка: ${root}`);
    expect(env).toContain("ветка feature/x");
  });
});

describe("дельты", () => {
  const f = (path: string, content: string) => ({ path, content, sha256: sha256(content), truncated: false });

  it("без изменений — null", () => {
    expect(renderUpdate([{ path: "/a", sha256: sha256("1") }], [f("/a", "1")])).toBeNull();
  });

  it("изменён, добавлен, удалён", () => {
    const text = renderUpdate(
      [
        { path: "/a", sha256: sha256("1") },
        { path: "/gone", sha256: sha256("x") },
      ],
      [f("/a", "2"), f("/new", "n")],
    );
    expect(text?.startsWith(UPDATE_HEADER)).toBe(true);
    expect(text).toContain("Новая версия заменяет прежнюю:\n## /a\n2");
    expect(text).toContain("Добавлен файл");
    expect(text).toContain("Файл /gone удалён");
  });
});

describe("Runner: замороженный префикс", () => {
  function setup() {
    const store = new SessionStore({ path: ":memory:" });
    const model = new FakeModel([{ text: "ок" }]);
    const runner = new Runner({
      store,
      model,
      tools: makeTools({}),
      systemPrompt: "SYS",
      instructions: (t) => readInstructionSource(t.cwd, { global: null }),
    });
    runner.start();
    const thread = store.createThread({ cwd: root, model: "fake" });
    const turn = async (text: string) => {
      runner.submit(thread.id, { text });
      await runner.idle();
    };
    const instrItems = () => store.history(thread.id).filter((h) => h.item.type === "instructions");
    return { store, model, runner, thread, turn, instrItems };
  }
  const system = (r: ChatRequest | undefined) => r?.messages[0]?.content;
  /** Снимок — второе сообщение (user), сразу после системного. */
  const context = (r: ChatRequest | undefined) => r?.messages[1];

  it("снимок один раз; правка файла → одно сообщение-дельта, системный промпт байт-в-байт тот же", async () => {
    const path = write("AGENTS.md", "Пиши тесты.");
    const { model, turn, instrItems } = setup();
    await turn("первый");
    expect(system(model.requests[0])).toBe("SYS");
    const first = context(model.requests[0]);
    expect(first?.role).toBe("user");
    expect(first?.content).toContain(CONTEXT_HEADER);
    expect(first?.content).toContain(SNAPSHOT_HEADER);
    expect(first?.content).toContain("Пиши тесты.");
    expect(first?.content).toContain("# Окружение");
    expect(model.requests[0]?.messages[2]?.content).toBe("первый");

    await turn("второй без изменений");
    expect(instrItems()).toHaveLength(1);
    expect(context(model.requests[1])).toEqual(first);

    writeFileSync(path, "Пиши тесты. Комментарии по-русски.");
    await turn("третий");
    expect(instrItems().map((h) => h.item.type === "instructions" && h.item.kind)).toEqual([
      "snapshot",
      "update",
    ]);
    const req = model.requests[2];
    expect(system(req)).toBe("SYS");
    expect(context(req)).toEqual(first);
    const msgs = req?.messages ?? [];
    const updateIdx = msgs.findIndex(
      (m) => typeof m.content === "string" && m.content.startsWith(UPDATE_HEADER),
    );
    expect(updateIdx).toBeGreaterThan(0);
    expect(msgs[updateIdx]?.role).toBe("user");
    expect(msgs[updateIdx]?.content).toContain("Комментарии по-русски.");
    // дельта стоит перед сообщением пользователя этого хода
    expect(msgs[updateIdx + 1]?.content).toBe("третий");
    // все предыдущие сообщения не изменились: префикс запроса 2 — начало запроса 3
    expect(msgs.slice(0, model.requests[1]?.messages.length)).toEqual(model.requests[1]?.messages);

    await turn("четвёртый");
    expect(instrItems()).toHaveLength(2);
  });

  it("удаление файла — дельта; без файлов снимок содержит только окружение", async () => {
    const path = write("AGENTS.md", "Правило.");
    const { model, turn } = setup();
    await turn("раз");
    rmSync(path);
    await turn("два");
    const msgs = model.requests[1]?.messages ?? [];
    expect(msgs.some((m) => typeof m.content === "string" && m.content.includes(`Файл ${path} удалён`))).toBe(
      true,
    );

    const empty = new SessionStore({ path: ":memory:" });
    const m2 = new FakeModel([{ text: "ок" }]);
    const r2 = new Runner({
      store: empty,
      model: m2,
      tools: makeTools({}),
      systemPrompt: "SYS",
      instructions: (t) => readInstructionSource(t.cwd, { global: null }),
    });
    r2.start();
    const t2 = empty.createThread({ cwd: join(root), model: "fake" });
    r2.submit(t2.id, { text: "x" });
    await r2.idle();
    const ctx = context(m2.requests[0])?.content;
    expect(ctx).not.toContain(SNAPSHOT_HEADER);
    expect(ctx).toContain("# Окружение");
  });

  it("ошибка чтения не валит ход", async () => {
    const store = new SessionStore({ path: ":memory:" });
    const model = new FakeModel([{ text: "ок" }]);
    const errors: unknown[] = [];
    const runner = new Runner({
      store,
      model,
      tools: makeTools({}),
      systemPrompt: "SYS",
      instructions: () => {
        throw new Error("нет доступа");
      },
      onError: (e) => errors.push(e),
    });
    runner.start();
    const thread = store.createThread({ cwd: root, model: "fake" });
    runner.submit(thread.id, { text: "x" });
    await runner.idle();
    expect(store.listTurns(thread.id)[0]?.status).toBe("completed");
    expect(errors).toHaveLength(1);
    expect(system(model.requests[0])).toBe("SYS");
    expect(model.requests[0]?.messages).toHaveLength(2);
  });
});

describe("buildMessages: дельты до компакции", () => {
  it("идут сразу после резюме", () => {
    const base = (id: string) => ({ id, threadId: "t", turnId: "u", createdAt: "2026-12-20T00:00:00.000Z" });
    const msgs = buildMessages("SYS", [
      {
        step: 0,
        done: true,
        item: { ...base("1"), type: "instructions", kind: "snapshot", files: [], text: "ENV" },
      },
      {
        step: 0,
        done: true,
        item: { ...base("2"), type: "instructions", kind: "update", files: [], text: "UPD" },
      },
      { step: 1, done: true, item: { ...base("3"), type: "userMessage", text: "старое" } },
      {
        step: 2,
        done: true,
        item: { ...base("4"), type: "compaction", summary: "Цель: X", tokensBefore: 10, tokensAfter: 1 },
      },
      { step: 3, done: true, item: { ...base("5"), type: "userMessage", text: "новое" } },
    ]);
    expect(msgs.map((m) => m.content)).toEqual([
      "SYS",
      "ENV",
      expect.stringContaining("Цель: X"),
      "UPD",
      "новое",
    ]);
  });
});
