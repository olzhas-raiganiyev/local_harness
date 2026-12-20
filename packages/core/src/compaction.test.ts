import type { ChatMessage, ChatRequest } from "@harness/model";
import { ModelError } from "@harness/model";
import type { Item } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools, type Reply } from "./__tests__/fakes.js";
import { chooseKeepFrom, choosePrune, SUMMARY_INSTRUCTION, thresholds } from "./compaction.js";
import {
  buildMessages,
  COMPACTION_PREFIX,
  PLACEHOLDER_IN_ARGS,
  prunedNote,
  shortenedNote,
} from "./history.js";
import { MSG_PLACEHOLDER_ARGS, Runner, type RunnerOptions } from "./runner.js";
import type { HistoryEntry } from "./store/store.js";
import { SessionStore } from "./store/store.js";

let n = 0;
const base = (turnId = "t1") => ({
  id: `i${n++}`,
  threadId: "th",
  turnId,
  createdAt: "2026-12-20T00:00:00.000Z",
});
const e = (item: Item, step = 0): HistoryEntry => ({ item, step, done: true });
const user = (text: string): Item => ({ ...base(), type: "userMessage", text });
const tc = (callId: string, content: string, args = '{"path":"/a"}'): Item => ({
  ...base(),
  type: "toolCall",
  callId,
  tool: "read_file",
  arguments: args,
  status: "completed",
  content,
});

/** Каждому assistant{toolCalls} сразу следуют tool-сообщения с теми же id — пары не разорваны. */
function pairsIntact(msgs: ChatMessage[]): boolean {
  for (let i = 0; i < msgs.length; i++) {
    const m = msgs[i];
    if (m?.role === "assistant" && m.toolCalls?.length) {
      const ids = m.toolCalls.map((c) => c.id);
      const next = msgs
        .slice(i + 1, i + 1 + ids.length)
        .map((x) => (x.role === "tool" ? x.toolCallId : null));
      if (JSON.stringify(next) !== JSON.stringify(ids)) return false;
    }
    if (m?.role === "tool") {
      const prev = msgs
        .slice(0, i)
        .reverse()
        .find((x) => x.role !== "tool");
      if (prev?.role !== "assistant") return false;
    }
  }
  return true;
}

describe("пороги", () => {
  it("~60% окна, но не выше «окно минус резерв»; хвост, цель фазы 1 и порог резюме — доли порога", () => {
    expect(thresholds(16_384)).toEqual({ threshold: 9830, tail: 3440, pruneTo: 7372, summaryAbove: 8847 });
    expect(thresholds(140_000).threshold).toBe(84_000);
    // малое окно: резерв — четверть окна
    expect(thresholds(1000).threshold).toBe(600);
  });
});

describe("граница хвоста", () => {
  const hist = () => [
    e(user("задача")),
    e(tc("a1", "x".repeat(1000)), 1),
    e(tc("a2", "y".repeat(1000)), 1),
    e(tc("b1", "z".repeat(1000)), 2),
    e(tc("c1", "w".repeat(1000)), 3),
  ];

  it("шаг не разрывается: граница на начале шага; минимум один шаг в хвосте", () => {
    const h = hist();
    expect(chooseKeepFrom(h, 1100)).toBe(h[4]?.item.id); // только шаг 3
    expect(chooseKeepFrom(h, 2200)).toBe(h[3]?.item.id); // шаги 2–3
    expect(chooseKeepFrom(h, 3000)).toBe(h[3]?.item.id); // шаг 1 (2 вызова) целиком не влезает
    expect(chooseKeepFrom(h, 10)).toBe(h[4]?.item.id); // бюджет меньше шага — всё равно один шаг
  });

  it("сжимать нечего — null (всё в хвосте; граница не сдвигается вперёд)", () => {
    const h = hist();
    expect(chooseKeepFrom(h, 100_000)).toBeNull();
    expect(chooseKeepFrom(h, 1100, 4)).toBeNull();
  });
});

describe("фаза 1: что сворачивать (D-047)", () => {
  const rd = (callId: string, path: string, size: number, step: number, extra: object = {}) =>
    e(tc(callId, "r".repeat(size), JSON.stringify({ path, ...extra })), step);
  const wr = (callId: string, path: string, step: number): HistoryEntry =>
    e(
      {
        ...(tc(callId, "ok", JSON.stringify({ path, content: "c".repeat(800) })) as object),
        tool: "write_file",
      } as Item,
      step,
    );
  const ids = (h: HistoryEntry[], picked: string[]) =>
    picked.map((id) => {
      const it = h.find((x) => x.item.id === id)?.item;
      return it?.type === "toolCall" ? it.callId : "?";
    });

  it("сценарий code-02: крупные данные уходят первыми, мелкие исходники остаются", () => {
    const h = [
      e(user("почини конвейер")),
      rd("load", "/etl/load.py", 670, 1),
      rd("render", "/etl/render.py", 610, 1),
      rd("csv", "/data/input.csv", 4000, 2),
      rd("csv2", "/data/input.csv", 2575, 3, { offset: 251 }),
      rd("run", "/run.py", 600, 4), // последний шаг — его модель ещё не видела
    ];
    expect(ids(h, choosePrune(h, 5000).pruned)).toEqual(["csv", "csv2"]);
    expect(ids(h, choosePrune(h, 100).pruned)).toEqual(["csv"]); // только сколько нужно
  });

  it("последний шаг не трогается, даже если он самый крупный", () => {
    const h = [e(user("x")), rd("a", "/a", 300, 1), rd("big", "/b", 9000, 2)];
    expect(ids(h, choosePrune(h, 100_000).pruned)).toEqual(["a"]);
  });

  it("сначала повторы и устаревшие чтения, потом крупное; уже свёрнутое — не кандидат", () => {
    const h = [
      e(user("x")),
      rd("dup1", "/a", 300, 1),
      rd("big", "/big", 5000, 2),
      rd("stale", "/c", 400, 3),
      wr("w", "/c", 4),
      rd("dup2", "/a", 300, 5),
      rd("last", "/z", 10, 6),
    ];
    expect(ids(h, choosePrune(h, 100_000).pruned)).toEqual(["dup1", "stale", "big", "dup2"]);
    expect(ids(h, choosePrune(h, 1).pruned)).toEqual(["dup1"]);
    const prune: Item = {
      ...base(),
      type: "compaction",
      kind: "prune",
      pruned: [h[1]?.item.id as string, h[2]?.item.id as string],
      summary: "",
      tokensBefore: 1,
      tokensAfter: 1,
    };
    expect(ids(h, choosePrune([...h, e(prune, 6)], 1).pruned)).toEqual(["stale"]);
  });
});

describe("аргументы и копирование заглушек (BUG-017)", () => {
  const sh = (callId: string, size: number, step: number): HistoryEntry =>
    e(
      {
        ...(tc(
          callId,
          "ok",
          JSON.stringify({ command: `python3 - <<'EOF'\n${"s".repeat(size)}\nEOF` }),
        ) as object),
        tool: "bash",
      } as Item,
      step,
    );
  const ids = (h: HistoryEntry[], picked: string[]) =>
    picked.map((id) => {
      const it = h.find((x) => x.item.id === id)?.item;
      return it?.type === "toolCall" ? it.callId : "?";
    });

  it("аргументы последних 4 шагов — только в крайнем случае, после всего остального", () => {
    const h = [
      e(user("x")),
      sh("old", 900, 1),
      sh("s2", 3000, 2), // шаги 2–5 — последние четыре
      sh("s3", 3000, 3),
      sh("s4", 3000, 4),
      sh("last", 3000, 5),
    ];
    // хватает старого вызова — свежие скрипты не трогаем
    expect(ids(h, choosePrune(h, 500).prunedArgs)).toEqual(["old"]);
    // не хватает — свежие идут в ход, но после старого; последний шаг — никогда
    const all = ids(h, choosePrune(h, 100_000).prunedArgs);
    expect(all[0]).toBe("old");
    expect(all).not.toContain("last");
    expect(all).toHaveLength(4);
  });

  it("сокращённые аргументы: начало строки и пометка; пометку ловит PLACEHOLDER_IN_ARGS", () => {
    const h = [e(user("x")), sh("old", 900, 1), sh("last", 10, 2)];
    const prune: Item = {
      ...base(),
      type: "compaction",
      kind: "prune",
      pruned: [],
      prunedArgs: [h[1]?.item.id as string],
      summary: "",
      tokensBefore: 1,
      tokensAfter: 1,
    };
    const msgs = buildMessages("S", [...h, e(prune, 2)]);
    const args = msgs.filter((m) => m.role === "assistant").map((m) => m.toolCalls?.[0]?.arguments ?? "");
    const cmd = JSON.parse(args[0] ?? "{}").command as string;
    expect(cmd.startsWith("python3 - <<'EOF'")).toBe(true);
    expect(cmd).toMatch(/… \[сокращено из \d+ симв\.\]$/);
    expect(PLACEHOLDER_IN_ARGS.test(args[0] ?? "")).toBe(true);
    expect(PLACEHOLDER_IN_ARGS.test(args[1] ?? "")).toBe(false); // свежий вызов — дословно
    // старый формат заглушки тоже ловится
    expect(PLACEHOLDER_IN_ARGS.test('{"command":"[сжато: 2973 символов]"}')).toBe(true);
  });
});

describe("сборка промпта с компакцией", () => {
  it("фаза 1 по списку pruned: свёрнуты только перечисленные вызовы", () => {
    const long = "x".repeat(500);
    const items = [e(user("задача")), e(tc("a1", long), 1), e(tc("b1", long), 2), e(tc("c1", long), 3)];
    const prune: Item = {
      ...base(),
      type: "compaction",
      kind: "prune",
      pruned: [items[2]?.item.id as string],
      summary: "",
      tokensBefore: 1,
      tokensAfter: 1,
    };
    const tools = buildMessages("S", [...items, e(prune)])
      .filter((m) => m.role === "tool")
      .map((m) => m.content);
    expect(tools).toEqual([long, prunedNote(500), long]);
  });

  it("фаза 1: до границы длинные результаты и аргументы → заглушки, короткие и хвост — дословно", () => {
    const long = "x".repeat(500);
    const items = [
      e(user("задача")),
      e(tc("a1", long, JSON.stringify({ path: "/a", content: "q".repeat(400) })), 1),
      e(tc("a2", "коротко"), 1),
      e(tc("b1", long), 2),
    ];
    const prune: Item = {
      ...base(),
      type: "compaction",
      kind: "prune",
      keepFrom: items[3]?.item.id as string,
      summary: "",
      tokensBefore: 1,
      tokensAfter: 1,
    };
    const msgs = buildMessages("S", [...items, e(prune)]);
    const tools = msgs.filter((m) => m.role === "tool").map((m) => m.content);
    expect(tools).toEqual([prunedNote(500), "коротко", long]);
    const args = msgs.find((m) => m.role === "assistant")?.toolCalls?.[0]?.arguments;
    expect(JSON.parse(args ?? "{}")).toEqual({
      path: "/a",
      content: `${"q".repeat(120)}${shortenedNote(400)}`,
    });
    expect(pairsIntact(msgs)).toBe(true);
  });

  it("фаза 2: резюме вместо середины; постановка задачи и хвост дословно; пары целы", () => {
    const items = [e(user("задача: почини тесты")), e(tc("a1", "старое"), 1), e(tc("b1", "свежее"), 2)];
    const sum: Item = {
      ...base(),
      type: "compaction",
      kind: "summary",
      keepFrom: items[2]?.item.id as string,
      summary: "## Цель\nX",
      tokensBefore: 9,
      tokensAfter: 3,
    };
    const msgs = buildMessages("S", [...items, e(sum), e(tc("c1", "после"), 3)]);
    const show = (m: ChatMessage) =>
      m.role === "assistant" && m.toolCalls ? `[${m.toolCalls.map((c) => c.id).join(",")}]` : m.content;
    expect(msgs.map(show)).toEqual([
      "S",
      `${COMPACTION_PREFIX}\n## Цель\nX`,
      "задача: почини тесты",
      "[b1]",
      "свежее",
      "[c1]",
      "после",
    ]);
    expect(pairsIntact(msgs)).toBe(true);
  });
});

describe("Runner: компакция перед шагом", () => {
  const LONG = "d".repeat(2000);
  function setup(script: (req: ChatRequest, i: number) => Reply, extra: Partial<RunnerOptions> = {}) {
    const store = new SessionStore({ path: ":memory:" });
    const model = new FakeModel(script);
    const runner = new Runner({
      store,
      model,
      tools: makeTools({ echo: echoTool }),
      systemPrompt: "SYS",
      contextWindow: 3000,
      compaction: true,
      ...extra,
    });
    runner.start();
    const thread = store.createThread({ cwd: "/work", model: "fake" });
    const compactions = () =>
      store
        .history(thread.id)
        .map((h) => h.item)
        .filter((i): i is Extract<Item, { type: "compaction" }> => i.type === "compaction");
    return { store, model, runner, thread, compactions };
  }
  const isSummary = (req: ChatRequest) => req.messages.at(-1)?.content === SUMMARY_INSTRUCTION;
  /** N обычных шагов с длинным echo, потом ответ; на запрос сжатия — summary(req). */
  const scripted = (steps: number, summary: (req: ChatRequest) => Reply) => {
    let k = 0;
    return (req: ChatRequest): Reply => {
      if (isSummary(req)) return summary(req);
      return k++ < steps ? { toolCalls: [call("echo", { text: LONG })] } : { text: "готово" };
    };
  };
  const script = scripted(8, () => ({ text: "## Цель\nэхо 8 раз\n## Прогресс\nсделано" }));

  it("без компакции окно переполняется; с ней ход завершается, есть prune и summary", async () => {
    const off = setup(
      scripted(8, () => ({ text: "-" })),
      { compaction: false },
    );
    off.runner.submit(off.thread.id, { text: "эхо 8 раз" });
    await off.runner.idle();
    expect(off.store.listTurns(off.thread.id)[0]?.error).toMatch(/^context_overflow/);

    const on = setup(script);
    on.runner.submit(on.thread.id, { text: "эхо 8 раз" });
    await on.runner.idle();
    expect(on.store.listTurns(on.thread.id)[0]?.status).toBe("completed");
    const kinds = on.compactions().map((c) => c.kind);
    expect(kinds).toContain("prune");
    expect(kinds).toContain("summary");
    for (const c of on.compactions()) expect(c.tokensAfter).toBeLessThan(c.tokensBefore);

    // запрос резюме: тот же префикс + инструкция, инструменты в запросе, вызывать нельзя
    const sumReq = on.model.requests.find(isSummary);
    expect(sumReq?.toolChoice).toBe("none");
    expect(sumReq?.tools?.length).toBeGreaterThan(0);
    expect(sumReq?.messages[0]?.content).toBe("SYS");
    // следующий обычный шаг видит резюме и постановку задачи; пары целы; полный журнал на месте
    const i = on.model.requests.findIndex(isSummary);
    const next = on.model.requests.slice(i + 1).find((r) => !isSummary(r));
    expect(next?.messages.some((m) => String(m.content).startsWith(COMPACTION_PREFIX))).toBe(true);
    expect(next?.messages.some((m) => m.content === "эхо 8 раз")).toBe(true);
    expect(pairsIntact(next?.messages ?? [])).toBe(true);
    const echoes = on.store.history(on.thread.id).filter((h) => h.item.type === "toolCall");
    expect(echoes).toHaveLength(8);
    expect(echoes.every((h) => h.item.type === "toolCall" && h.item.content === `echo: ${LONG}`)).toBe(true);
  });

  it("повторное резюме видит прежнее (обновляет, а не пишет заново)", async () => {
    const s = setup(
      scripted(10, (req) => {
        const prev = req.messages.find((m) => String(m.content).startsWith(COMPACTION_PREFIX));
        return { text: prev ? `обновлено после: ${String(prev.content).length}` : "первое резюме" };
      }),
      { compaction: { summaryShare: 0 } },
    );
    s.runner.submit(s.thread.id, { text: "много" });
    await s.runner.idle();
    const summaries = s
      .compactions()
      .filter((c) => c.kind === "summary")
      .map((c) => c.summary);
    expect(summaries.length).toBeGreaterThanOrEqual(2);
    expect(summaries[0]).toBe("первое резюме");
    expect(summaries[1]).toMatch(/^обновлено после/);
  });

  it("вызов с пометкой сжатой истории в аргументах не исполняется (BUG-017)", async () => {
    let k = 0;
    const s = setup(
      () =>
        k++ === 0
          ? {
              toolCalls: [
                call("echo", { text: "[сжато: 2973 символов]" }),
                call("echo", { text: `print(1)${shortenedNote(900)}` }),
              ],
            }
          : { text: "понял" },
      { compaction: false },
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    const calls = s.store
      .history(s.thread.id)
      .map((h) => h.item)
      .filter((i): i is Extract<Item, { type: "toolCall" }> => i.type === "toolCall");
    expect(calls).toHaveLength(2);
    for (const c of calls) {
      expect(c.status).toBe("failed");
      expect(c.content).toBe(MSG_PLACEHOLDER_ARGS);
    }
    expect(s.store.listTurns(s.thread.id)[0]?.status).toBe("completed");
  });

  it("ошибка модели при резюме не валит ход: остаётся фаза 1", async () => {
    const errors: unknown[] = [];
    const s = setup(
      scripted(4, () => ({ error: new ModelError("http", "HTTP 500") })),
      { compaction: { summaryShare: 0 }, onError: (x) => errors.push(x) },
    );
    s.runner.submit(s.thread.id, { text: "эхо" });
    await s.runner.idle();
    expect(s.store.listTurns(s.thread.id)[0]?.status).toBe("completed");
    expect(s.compactions().map((c) => c.kind)).toEqual(expect.arrayContaining(["prune"]));
    expect(s.compactions().some((c) => c.kind === "summary")).toBe(false);
    expect(errors.length).toBeGreaterThan(0);
  });
});
