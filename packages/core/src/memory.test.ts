import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest } from "@harness/model";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, FakeModel, makeTools, type Reply } from "./__tests__/fakes.js";
import { readInstructionSource } from "./instructions.js";
import {
  knownMemory,
  loadMemoryOptions,
  MEMORY,
  MEMORY_HEADER,
  MEMORY_UPDATE_HEADER,
  MemoryStore,
  memoryHint,
} from "./memory.js";
import { Runner, type RunnerOptions } from "./runner.js";
import { SessionStore } from "./store/store.js";
import { TASK } from "./subagents.js";

let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-mem-"));
  dir = join(root, "memory");
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const file = (name: string) => readFileSync(join(dir, name), "utf8");
const seed = (name: string, text: string) => {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), text);
};

describe("MemoryStore", () => {
  it("add, replace, remove по фрагменту; одна запись — одна строка", () => {
    const m = new MemoryStore({ dir });
    expect(m.apply({ action: "add", target: "user", text: "Отвечать\n  коротко" }).isError).toBe(false);
    m.apply({ action: "add", target: "user", text: "- JSON: отступ 3 пробела" });
    expect(file("USER.md")).toBe("- Отвечать коротко\n- JSON: отступ 3 пробела\n");
    const r = m.apply({ action: "replace", target: "user", old_text: "json", text: "JSON: табуляция" });
    expect(r.content).toContain("- JSON: табуляция");
    expect(file("USER.md")).toBe("- Отвечать коротко\n- JSON: табуляция\n");
    m.apply({ action: "remove", target: "user", old_text: "коротко" });
    expect(file("USER.md")).toBe("- JSON: табуляция\n");
    expect(readdirSync(dir)).toEqual(["USER.md"]);
    expect(statSync(join(dir, "USER.md")).mode & 0o777).toBe(0o600);
  });

  it("дубль не пишется: ни через add, ни через replace", () => {
    const m = new MemoryStore({ dir });
    m.apply({ action: "add", target: "user", text: "Команда Альфа" });
    expect(m.apply({ action: "add", target: "user", text: "команда альфа" }).content).toContain("уже есть");
    m.apply({ action: "add", target: "user", text: "Команда Бета" });
    m.apply({ action: "replace", target: "user", old_text: "Альфа", text: "Команда Бета" });
    expect(m.read("user").entries).toEqual(["Команда Бета"]);
  });

  it("сверх лимита — отказ с подсказкой, файл не тронут; разросшийся руками файл можно сокращать", () => {
    const m = new MemoryStore({ dir, limits: { user: 20 } });
    m.apply({ action: "add", target: "user", text: "0123456789" });
    const r = m.apply({ action: "add", target: "user", text: "0123456789ab" });
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/[Сс]начала объедини/);
    expect(r.file).toBeUndefined();
    expect(file("USER.md")).toBe("- 0123456789\n");
    seed("USER.md", `- ${"a".repeat(30)}\n- ${"b".repeat(30)}\n`);
    expect(m.apply({ action: "replace", target: "user", old_text: "bbb", text: "b" }).isError).toBe(false);
    expect(
      m.apply({ action: "replace", target: "user", old_text: "aaa", text: "a".repeat(40) }).isError,
    ).toBe(true);
  });

  it("лимиты по умолчанию — 1375 и 2200", () => {
    expect(new MemoryStore({ dir }).readAll().map((f) => f.limit)).toEqual([1375, 2200]);
  });

  it("фрагмент: нет — показать записи, несколько — попросить длиннее, другой файл — найти", () => {
    const m = new MemoryStore({ dir });
    m.apply({ action: "add", target: "memory", text: "Стенд слушает 8437" });
    m.apply({ action: "add", target: "memory", text: "Стенд перезапускает cron" });
    expect(m.apply({ action: "remove", target: "memory", old_text: "нет такого" }).content).toContain("8437");
    expect(m.apply({ action: "remove", target: "memory", old_text: "стенд" }).content).toContain(
      "в 2 записях",
    );
    expect(m.read("memory").entries).toHaveLength(2);
    const r = m.apply({ action: "replace", target: "user", old_text: "8437", text: "Стенд слушает 9000" });
    expect(r.isError).toBe(false);
    expect(m.read("memory").entries[0]).toBe("Стенд слушает 9000");
    expect(existsSync(join(dir, "USER.md"))).toBe(false);
  });

  it("заголовки и пустые строки человека сохраняются и записями не считаются", () => {
    seed("MEMORY.md", "# Мои заметки\n\nпорт 80\n\n# Ещё\n* путь /x\n");
    const m = new MemoryStore({ dir });
    const before = m.read("memory");
    expect(before.entries).toEqual(["порт 80", "путь /x"]);
    m.apply({ action: "replace", target: "memory", old_text: "/x", text: "путь /y" });
    m.apply({ action: "remove", target: "memory", old_text: "порт" });
    expect(file("MEMORY.md")).toBe("# Мои заметки\n\n\n# Ещё\n- путь /y\n");
  });

  it("неполные аргументы — понятная ошибка", () => {
    const m = new MemoryStore({ dir });
    expect(m.apply({ action: "add", target: "user", text: "  " }).isError).toBe(true);
    expect(m.apply({ action: "replace", target: "user", text: "x" }).content).toContain("old_text");
    expect(m.apply({ action: "add", text: "x" }).content).toContain("target");
    expect(existsSync(dir)).toBe(false);
  });
});

describe("настройки", () => {
  it("config.json: enabled и readFirst; без файла и с битым — включено", () => {
    expect(loadMemoryOptions(root)).toEqual({ dir, readFirst: true });
    writeFileSync(join(root, "config.json"), "{");
    expect(loadMemoryOptions(root)).toEqual({ dir, readFirst: true });
    writeFileSync(join(root, "config.json"), '{"memory":{"readFirst":false}}');
    expect(loadMemoryOptions(root)).toEqual({ dir, readFirst: false });
    writeFileSync(join(root, "config.json"), '{"memory":{"enabled":false}}');
    expect(loadMemoryOptions(root)).toBe(false);
    expect(memoryHint({ readFirst: true })).toContain("Сначала прочитай");
    expect(memoryHint({ readFirst: false })).not.toContain("Сначала прочитай");
  });
});

describe("Runner: память в префиксе (K3)", () => {
  function setup(script: Reply[], extra: Partial<RunnerOptions> = {}) {
    const store = new SessionStore({ path: ":memory:" });
    const model = new FakeModel(script);
    const runner = new Runner({
      store,
      model,
      tools: makeTools({ read_file: { run: async () => ({ content: "x" }) } }),
      systemPrompt: "SYS",
      instructions: (t) => readInstructionSource(t.cwd, { global: null }),
      memory: { dir },
      ...extra,
    });
    runner.start();
    const turn = async (threadId: string, text: string) => {
      runner.submit(threadId, { text });
      await runner.idle();
      return store.history(threadId);
    };
    const thread = () => store.createThread({ cwd: root, model: "fake" }).id;
    return { store, model, turn, thread };
  }
  const texts = (r: ChatRequest | undefined) => (r?.messages ?? []).map((m) => String(m.content));
  const updates = (r: ChatRequest | undefined) => texts(r).filter((t) => t.startsWith(MEMORY_UPDATE_HEADER));

  it("запись посреди треда меняет файл, но не байты префикса; своя запись дельтой не приходит", async () => {
    seed("USER.md", "- JSON: 3 пробела\n");
    const s = setup([
      {
        toolCalls: [
          call(MEMORY, { action: "replace", target: "user", old_text: "3 пробела", text: "JSON: табуляция" }),
        ],
      },
      { text: "ок" },
    ]);
    const t = s.thread();
    await s.turn(t, "раз");
    await s.turn(t, "два");
    expect(file("USER.md")).toBe("- JSON: табуляция\n");
    const [a, b, c] = s.model.requests;
    expect(texts(a)[1]).toContain(MEMORY_HEADER);
    expect(texts(a)[1]).toContain("- JSON: 3 пробела");
    for (const next of [b, c]) {
      expect(JSON.stringify(next?.tools)).toBe(JSON.stringify(a?.tools));
      expect(JSON.stringify(next?.messages.slice(0, a?.messages.length))).toBe(JSON.stringify(a?.messages));
    }
    expect(updates(c)).toHaveLength(0);
  });

  it("новый тред видит запись в снимке; старый — дельтой один раз в начале хода", async () => {
    const s = setup([
      { text: "ок" },
      { toolCalls: [call(MEMORY, { action: "add", target: "memory", text: "Стенд: порт 8437" })] },
      { text: "ок" },
    ]);
    const [old, writer] = [s.thread(), s.thread()];
    await s.turn(old, "первый");
    await s.turn(writer, "запомни");
    await s.turn(old, "второй");
    const req = s.model.requests.at(-1);
    expect(texts(req)[1]).not.toContain("8437");
    expect(updates(req)).toHaveLength(1);
    expect(updates(req)[0]).toContain("Стенд: порт 8437");
    expect(texts(req).at(-1)).toBe("второй");
    await s.turn(old, "третий");
    expect(updates(s.model.requests.at(-1))).toHaveLength(1);
    await s.turn(s.thread(), "новый");
    expect(texts(s.model.requests.at(-1))[1]).toContain("Стенд: порт 8437");
  });

  it("чужая запись в другой файл не теряется, когда тред сам пишет в свой", async () => {
    const s = setup([
      { text: "ок" },
      { toolCalls: [call(MEMORY, { action: "add", target: "user", text: "Моё" })] },
      { text: "ок" },
    ]);
    const t = s.thread();
    await s.turn(t, "раз");
    s.model.requests.length = 1;
    // чужой тред пишет уже во время хода: модель этого треда о записи ещё не знает
    const other = new MemoryStore({ dir });
    const off = s.store.subscribe((e) => {
      if (e.type === "item/completed" && e.item.type === "toolCall")
        other.apply({ action: "add", target: "memory", text: "Чужое" });
    });
    await s.turn(t, "два");
    off();
    await s.turn(t, "три");
    const u = updates(s.model.requests.at(-1));
    expect(u).toHaveLength(1);
    expect(u[0]).toContain("Чужое");
    expect(u[0]).not.toContain("Моё");
  });

  it("запись, свёрнутая резюме, снова считается невиденной", async () => {
    const s = setup([
      { toolCalls: [call(MEMORY, { action: "add", target: "user", text: "Моё" })] },
      { text: "ок" },
    ]);
    const t = s.thread();
    const hist = await s.turn(t, "раз");
    const path = join(dir, "USER.md");
    const now = new MemoryStore({ dir }).read("user").sha256;
    const sha = (h: typeof hist) => knownMemory(h).find((r) => r.path === path)?.sha256;
    expect(sha(hist)).toBe(now);
    const base = { threadId: t, turnId: "trn", createdAt: "2026-12-22T00:00:00.000Z" };
    const summary = { ...base, id: "itm_sum", type: "compaction" as const, kind: "summary" as const };
    expect(
      sha([
        ...hist,
        { step: 1, done: true, item: { ...summary, summary: "x", tokensBefore: 1, tokensAfter: 1 } },
      ]),
    ).not.toBe(now);
  });

  it("субагенту память и инструмент не даются; без memory всё как раньше", async () => {
    seed("USER.md", "- СЕКРЕТНОЕ-ПРЕДПОЧТЕНИЕ\n");
    const s = setup(
      [
        { toolCalls: [call(TASK, { description: "поиск", prompt: "найди" })] },
        { text: "отчёт" },
        { text: "ок" },
      ],
      { subagents: true },
    );
    await s.turn(s.thread(), "раз");
    const [parent, child] = s.model.requests;
    expect(parent?.tools?.map((x) => x.name)).toEqual(["read_file", TASK, MEMORY]);
    expect(child?.tools?.map((x) => x.name)).toEqual(["read_file"]);
    expect(JSON.stringify(child)).not.toContain("СЕКРЕТНОЕ-ПРЕДПОЧТЕНИЕ");

    const store = new SessionStore({ path: ":memory:" });
    const model = new FakeModel([{ text: "ок" }]);
    const off = new Runner({ store, model, tools: makeTools({}), systemPrompt: "SYS" });
    off.start();
    off.submit(store.createThread({ cwd: root, model: "fake" }).id, { text: "x" });
    await off.idle();
    expect(model.requests[0]?.messages).toHaveLength(2);
    expect(model.requests[0]?.messages[0]?.content).toBe("SYS");
  });

  it("ошибка инструмента — failed без ссылки на файл, ход продолжается", async () => {
    const s = setup([
      { toolCalls: [call(MEMORY, { action: "remove", target: "user", old_text: "нет" })] },
      { text: "ок" },
    ]);
    const h = await s.turn(s.thread(), "раз");
    const c = h.map((e) => e.item).find((i) => i.type === "toolCall");
    expect(c).toMatchObject({ status: "failed" });
    expect(c?.type === "toolCall" && c.metadata?.memoryFile).toBeFalsy();
  });
});
