import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type ChatRequest,
  type ChatResult,
  effortsOf,
  type ModelClient,
  type ReasoningEffort,
  type StreamEvent,
} from "@harness/model";
import { type DurableEvent, RpcClient } from "@harness/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { environmentContext } from "./instructions.js";
import { Runner, THINKING_CUT_NUDGE } from "./runner.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";
import { SessionStore } from "./store/store.js";
import { TASK } from "./subagents.js";

type Step = {
  text?: string;
  reasoning?: string;
  calls?: string[];
  finish?: string;
  tokens?: number;
  ms?: number;
};

let store: SessionStore;
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "effort-"));
  store = new SessionStore({ path: ":memory:" });
});

function setup(steps: Step[], opts: { reasoningEffort?: ReasoningEffort; contextWindow?: number } = {}) {
  const seen: ChatRequest[] = [];
  const model = {
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent, ChatResult> {
      seen.push(req);
      const s = steps.shift();
      if (!s) throw new Error("сценарий кончился");
      if (s.reasoning) yield { type: "reasoning", delta: s.reasoning };
      if (s.text) yield { type: "text", delta: s.text };
      const result: ChatResult = {
        content: s.text ?? "",
        reasoning: s.reasoning ?? "",
        toolCalls: (s.calls ?? []).map((name, i) => ({
          id: `c${i}`,
          name,
          arguments: name === TASK ? '{"description":"поиск","prompt":"найди"}' : "{}",
        })),
        finishReason: s.finish ?? "stop",
        usage: { promptTokens: 100, completionTokens: s.tokens ?? 5 },
        timings: { ttftMs: 100, totalMs: 100 + (s.ms ?? 0) },
      };
      yield { type: "done", result };
      return result;
    },
    chat: () => Promise.reject(new Error("не нужен")),
  } as unknown as ModelClient;
  const runner = new Runner({
    store,
    model,
    systemPrompt: "SYS",
    subagents: true,
    tools: {
      schemas: () => [{ name: "look", description: "", parameters: { type: "object", properties: {} } }],
      run: async () => ({ ok: true, content: "ок" }),
    } as never,
    contextWindow: 65_536,
    maxTokens: 4096,
    reasoningEffort: "none",
    compaction: false,
    ...opts,
  } as never);
  const thread = store.createThread({ cwd, model: "m", title: "т" });
  const ask = (text = "привет") =>
    new Promise<Extract<DurableEvent, { type: "turn/completed" }>>((resolve) => {
      const { turnId } = runner.submit(thread.id, { text });
      const off = store.subscribe((e) => {
        if (e.type !== "turn/completed" || e.turnId !== turnId) return;
        off();
        resolve(e);
      });
    });
  return { runner, thread, ask, seen };
}

describe("режим рассуждений треда (D-087)", () => {
  it("не выбран — как настроено у ядра, лимит ответа прежний", async () => {
    const { ask, seen } = setup([{ text: "да" }]);
    await ask();
    expect(seen[0]).toMatchObject({ reasoningEffort: "none", maxTokens: 4096 });
  });

  it("выбранный действует со следующего хода и прибавляет запас на рассуждения", async () => {
    const { ask, seen, thread } = setup([{ text: "раз" }, { text: "два" }]);
    await ask();
    expect(store.setThreadEffort(thread.id, "low").effort).toBe("low");
    await ask();
    expect(seen[1]).toMatchObject({ reasoningEffort: "low", maxTokens: 8192 });
  });

  it("в малом окне запас не больше его четверти", async () => {
    const { ask, seen, thread } = setup([{ text: "да" }], { contextWindow: 16_000 });
    store.setThreadEffort(thread.id, "xhigh");
    await ask();
    expect(seen[0]?.maxTokens).toBe(8096);
  });

  it("рассуждение съело весь ответ → ещё шаг уже без него, потом режим возвращается", async () => {
    const { ask, seen, thread } = setup([
      { reasoning: "думаю и думаю", finish: "length" },
      { calls: ["look"] },
      { text: "ответ" },
    ]);
    store.setThreadEffort(thread.id, "xhigh");
    expect((await ask()).status).toBe("completed");
    expect(seen.map((r) => r.reasoningEffort)).toEqual(["xhigh", "none", "xhigh"]);
    expect(seen[1]?.messages.at(-1)?.content).toBe(THINKING_CUT_NUDGE);
    expect(seen[1]?.maxTokens).toBe(4096);
  });

  it("модель рассуждает и без спроса → второй раз подряд не повторяем", async () => {
    const { ask, seen } = setup([
      { reasoning: "думаю", finish: "length" },
      { reasoning: "опять думаю", finish: "length" },
    ]);
    expect((await ask()).status).toBe("completed");
    expect(seen).toHaveLength(2);
  });

  it("субагент думает так же, как чат", async () => {
    const { ask, seen, thread } = setup([{ calls: [TASK] }, { text: "отчёт" }, { text: "готово" }]);
    store.setThreadEffort(thread.id, "medium");
    await ask();
    expect(seen.map((r) => r.reasoningEffort)).toEqual(["medium", "medium", "medium"]);
  });

  it("ветка чата наследует режим; он переживает перезапуск и приходит событием", async () => {
    const { ask, thread } = setup([{ text: "да" }]);
    store.setThreadEffort(thread.id, "xhigh");
    await ask();
    expect(store.forkThread(thread.id).effort).toBe("xhigh");
    expect(store.getThread(thread.id)?.effort).toBe("xhigh");
    expect(store.eventsAfter(thread.id, 0).map((e) => e.type)).toContain("thread/effortChanged");
  });
});

it("окно узнаёт режимы модели и меняет режим чата", async () => {
  const { runner, ask } = setup([{ text: "ответ", tokens: 100, ms: 4000 }]);
  const server = new RpcServer(
    { store, runner, model: "m", reasoningEffort: "none", efforts: ["none", "low"] } as never,
    new ApprovalBroker(),
    new QuestionBroker(),
  );
  const pair = memoryPair();
  server.connect(pair.server);
  const client = new RpcClient(pair.client, { timeoutMs: 5_000 });
  expect(await client.request("model/info", {})).toEqual({
    key: "m",
    efforts: ["none", "low"],
    effort: "none",
  });
  const { thread } = await client.request("thread/start", { cwd, effort: "low" });
  expect(thread.effort).toBe("low");
  const next = await client.request("thread/setEffort", { threadId: thread.id, effort: "none" });
  expect(next.thread.effort).toBe("none");
  await ask();
  const { info } = await client.request("thread/list", {});
  expect(Object.values(info ?? {}).map((i) => i.speed)).toContain(25);
});

it("дата сессии — по часам человека, а не по UTC (BUG-045)", () => {
  expect(environmentContext(cwd, new Date(2026, 11, 26, 2, 15))).toContain("Дата начала сессии: 2026-12-26");
  expect(environmentContext(cwd, new Date(2026, 11, 26, 23, 50))).toContain("Дата начала сессии: 2026-12-26");
});

describe("скорость (D-087)", () => {
  it("считается от первого токена: чтение промпта и инструменты не входят", async () => {
    const { ask, runner, thread } = setup([
      { calls: ["look"], tokens: 50, ms: 2000 },
      { text: "готово", tokens: 90, ms: 3000 },
    ]);
    expect((await ask()).usage).toMatchObject({ written: 140, writeMs: 5000 });
    expect(runner.speedOf(thread.id)).toBe(30);
  });

  it("по ответу из пары слов скорость не меряется: остаётся прежняя", async () => {
    const { ask, runner, thread } = setup([
      { text: "длинный", tokens: 100, ms: 4000 },
      { text: "да", tokens: 2, ms: 60 },
    ]);
    await ask();
    await ask();
    expect(runner.speedOf(thread.id)).toBe(25);
  });
});

it("режимы модели: off — это none, on — повтор среднего, порядок — от слабого к сильному", () => {
  expect(effortsOf(["off", "low", "medium", "xhigh", "on"])).toEqual(["none", "low", "medium", "xhigh"]);
  expect(effortsOf(["on", "off"])).toEqual(["none", "medium"]);
  expect(effortsOf([])).toEqual([]);
});
