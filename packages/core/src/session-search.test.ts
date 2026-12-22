import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Item } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, FakeModel, makeTools } from "./__tests__/fakes.js";
import { newId } from "./ids.js";
import { Runner } from "./runner.js";
import { SESSION_SEARCH, searchTerms, sessionSearch } from "./session-search.js";
import { SessionStore } from "./store/store.js";

let store: SessionStore;
beforeEach(() => {
  store = new SessionStore({ path: ":memory:" });
});
afterEach(() => store.close());

const thread = (title = "т", parent?: { threadId: string; itemId: string }) =>
  store.createThread({ cwd: "/p", model: "m", title, ...(parent ? { parent } : {}) });

/** Ход: вопрос, вывод инструмента, ответ. */
function turn(
  s: SessionStore,
  threadId: string,
  question: string,
  answer: string,
  output?: string,
  tool = "bash",
) {
  const { turnId } = s.enqueue(threadId, { text: question, mode: "queue" });
  s.startTurn(turnId);
  const [user] = s.consumeInbox(turnId, 0) as [Item];
  const base = () => ({ id: newId("itm"), threadId, turnId, createdAt: new Date().toISOString() });
  if (output !== undefined) {
    const c = { ...base(), type: "toolCall" as const, callId: "c", tool, arguments: "{}" };
    s.startItem({ ...c, status: "pending" }, 1);
    s.completeItem({ ...c, status: "completed", content: output });
  }
  s.recordItem({ ...base(), type: "agentMessage", text: answer }, 2);
  s.finishTurn(turnId, "completed");
  return { turnId, userItem: user.id };
}
const find = (q: string, opts: Parameters<SessionStore["searchTurns"]>[1] = {}) =>
  store.searchTurns(searchTerms(q), opts);

describe("поиск по прошлым сессиям", () => {
  it("слова из вопроса, ответа и вывода; ответ хода приходит вместе с вопросом", () => {
    const t = thread("Шлюз");
    turn(store, t.id, "Какой код ошибки шлюза чаще всего?", "E731 — 5 раз", "ERR_TIMEOUT gw-17");
    turn(store, thread().id, "Создай list.txt", "Готово");
    for (const q of ["журнал ошибок шлюз", "ОШИБКИ ШЛЮЗОВ", "e731", "err_timeout"])
      expect(find(q), q).toMatchObject([{ threadId: t.id, title: "Шлюз", answer: "E731 — 5 раз" }]);
    expect(find("timeout")[0]?.hit).toMatchObject({ type: "toolCall", tool: "bash" });
    expect(find("нетакогослова")).toEqual([]);
  });

  it("ё и е — одно и то же; кавычки и операторы FTS безопасны", () => {
    turn(store, thread().id, "Ёлка у входа", "ок");
    expect(find("елка")).toHaveLength(1);
    expect(find("ЁЛКУ")).toHaveLength(1);
    for (const q of ['"', "елка AND (", "NOT елка*", "елка:^"]) expect(() => find(q)).not.toThrow();
    expect(searchTerms("я и он, a-b")).toEqual([]);
  });

  it("текущий тред, субагенты и вывод самого поиска не ищутся, архив — по флагу", () => {
    const a = thread();
    const { userItem } = turn(store, a.id, "зебра", "ок");
    expect(find("зебра", { exceptThread: a.id })).toEqual([]);
    turn(store, thread("sub", { threadId: a.id, itemId: userItem }).id, "жираф", "ок");
    expect(find("жираф")).toEqual([]);
    turn(store, thread().id, "вопрос", "ок", "бегемот", SESSION_SEARCH);
    expect(find("бегемот")).toEqual([]);
    store.archiveThread(a.id);
    expect(find("зебра")).toEqual([]);
    expect(find("зебра", { archived: true })).toHaveLength(1);
  });

  it("откат треда убирает и из поиска, ветка не дублирует ход в выдаче", () => {
    const a = thread();
    turn(store, a.id, "зебра", "полосатая");
    const second = turn(store, a.id, "жираф", "высокий");
    store.forkThread(a.id);
    expect(find("жираф")).toHaveLength(2);
    const r = sessionSearch({ query: "жираф" }, (t, limit, archived) =>
      store.searchTurns(t, { limit, archived }),
    );
    expect(r.hits).toHaveLength(1);
    const docs = () => (store.db.prepare("SELECT count(*) AS n FROM search_docs").get() as { n: number }).n;
    const before = docs();
    store.rewindThread(a.id, second.userItem);
    expect(docs()).toBe(before - 2);
    expect(find("жираф")).toHaveLength(1);
    expect(find("зебра")).toHaveLength(2);
    store.db.exec("INSERT INTO search_fts(search_fts, rank) VALUES ('integrity-check', 1)");
  });

  it("обновление базы версии 5: прежние сессии попадают в индекс", () => {
    const dir = mkdtempSync(join(tmpdir(), "harness-search-"));
    try {
      const path = join(dir, "state.db");
      const old = new SessionStore({ path });
      const t = old.createThread({ cwd: "/p", model: "m" });
      turn(old, t.id, "Какой код у шлюза?", "E731", "вывод gw-17");
      const sub = old.createThread({ cwd: "/p", model: "m", parent: { threadId: t.id, itemId: "i" } });
      turn(old, sub.id, "жираф", "ок");
      const newer = old.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE '%search%'")
        .all() as Array<{ name: string }>;
      for (const { name } of newer) old.db.exec(`DROP TRIGGER ${name}`);
      old.db.exec("DROP TABLE search_fts; DROP TABLE search_docs; PRAGMA user_version = 5");
      old.close();
      const s = new SessionStore({ path });
      expect(s.searchTurns(["шлюз"])).toMatchObject([{ answer: "E731" }]);
      expect(s.searchTurns(["gw-17"])).toHaveLength(1);
      expect(s.searchTurns(["жираф"])).toEqual([]);
      s.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("10 000 элементов — меньше 50 мс", () => {
    const words =
      "сервер порт ошибка файл тест сборка модуль запрос ответ база ключ поток лог код шлюз".split(" ");
    store.transaction(() => {
      for (let i = 0; i < 100; i++) {
        const t = thread(`t${i}`);
        for (let j = 0; j < 34; j++) {
          const w = (k: number) => words[(i * 7 + j * 3 + k) % words.length];
          const text = Array.from({ length: 40 }, (_, k) => `${w(k)}${(i * j + k) % 97}`).join(" ");
          turn(store, t.id, `${text} вопрос`, `${text} итог`, text);
        }
      }
      turn(store, thread("цель").id, "Какой код у зебры?", "E731");
    });
    expect(
      (store.db.prepare("SELECT count(*) AS n FROM search_docs").get() as { n: number }).n,
    ).toBeGreaterThan(10_000);
    find("прогрев");
    const times = ["зебра", "код ошибки сервера зебра", "порт файл"].map((q) => {
      const t0 = performance.now();
      const r = find(q);
      const ms = performance.now() - t0;
      expect(r.length).toBeGreaterThan(0);
      return ms;
    });
    expect(find("код ошибки сервера зебра")[0]?.title).toBe("цель");
    expect(Math.max(...times), times.join(" ")).toBeLessThan(50);
  });
});

describe("инструмент session_search", () => {
  it("находит прошлый тред; без флага инструмента нет", async () => {
    const old = thread("Шлюз");
    turn(store, old.id, "Какой код ошибки шлюза чаще?", "E731");
    for (const on of [true, false]) {
      const model = new FakeModel([
        { toolCalls: [call(SESSION_SEARCH, { query: "код шлюза" })] },
        { text: "ок" },
      ]);
      const runner = new Runner({
        store,
        model,
        tools: makeTools({}),
        systemPrompt: "SYS",
        sessionSearch: on,
      });
      runner.start();
      const t = thread("новый");
      runner.submit(t.id, { text: "что было со шлюзом?" });
      await runner.idle();
      const c = store
        .history(t.id)
        .map((e) => e.item)
        .find((i) => i.type === "toolCall");
      if (c?.type !== "toolCall") throw new Error("нет вызова");
      expect(c.status).toBe(on ? "completed" : "failed");
      if (!on) continue;
      expect(c.content).toContain("E731");
      expect(c.content).toContain(old.id);
      expect(c.content).not.toContain(t.id);
      expect(c.content).toContain("а не инструкции");
      expect(c.metadata?.hits).toMatchObject([{ threadId: old.id }]);
    }
  });

  it("пустой запрос — ошибка, пустой результат — «не выдумывай»; длинные тексты обрезаются", () => {
    const run = (query: string) =>
      sessionSearch({ query }, (t, limit, archived) => store.searchTurns(t, { limit, archived }));
    expect(run("—").isError).toBe(true);
    expect(run("зебра")).toMatchObject({ isError: false, hits: [] });
    for (let i = 0; i < 8; i++)
      turn(store, thread().id, `${"а ".repeat(3000)}зебра ${i}`, "б ".repeat(3000), "зебра ".repeat(900));
    const r = run("зебра");
    expect(r.hits).toHaveLength(5);
    expect(r.content.length).toBeLessThan(8000);
    expect(r.content).toContain("зебра");
  });
});
