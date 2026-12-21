import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest } from "@harness/model";
import { type ApprovalDecision, type DurableEvent, type Item, RpcClient } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { buildMessages } from "./history.js";
import { ASK_USER, MODE_TEXT, MSG_PLAN_BLOCKED, type QuestionHandler } from "./modes.js";
import { MSG_INTERRUPTED_DURING, Runner } from "./runner.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";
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

function setup(opts: { askUser?: QuestionHandler; decide?: () => ApprovalDecision } = {}) {
  const store = new SessionStore({ path: ":memory:" });
  const ws = tmp("harness-mode-ws-");
  let script: Reply[] = [];
  let i = 0;
  const model = new FakeModel(() => script[i++] ?? { text: "ок" });
  let asked = 0;
  const runner = new Runner({
    store,
    model,
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
    systemPrompt: "SYS",
    requestApproval: async () => {
      asked++;
      return opts.decide?.() ?? "decline";
    },
    ...(opts.askUser ? { askUser: opts.askUser } : {}),
  });
  runner.start();
  const thread = store.createThread({ cwd: ws, model: "fake" });
  const turn = async (text: string, replies: Reply[]) => {
    script = [...script, ...replies];
    const { turnId } = runner.submit(thread.id, { text });
    await runner.idle();
    return turnId;
  };
  const push = (replies: Reply[]) => {
    script = [...script, ...replies];
  };
  const items = () => store.history(thread.id).map((h) => h.item);
  const calls = () => items().filter((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall");
  return { store, runner, model, thread, ws, turn, push, items, calls, asked: () => asked };
}

const toolNames = (r: ChatRequest | undefined) => (r?.tools ?? []).map((t) => t.name);

describe("режимы build / plan (P2-07)", () => {
  it("в plan инструментов записи нет в списке модели; порядок остальных тот же; префикс не меняется", async () => {
    const s = setup();
    await s.turn("сначала сборка", [{ text: "ок" }]);
    const build = s.model.requests.at(-1);
    s.store.setThreadMode(s.thread.id, "plan");
    await s.turn("теперь план", [{ text: "план готов" }]);
    const plan = s.model.requests.at(-1);

    expect(toolNames(build)).toContain("write_file");
    expect(toolNames(plan)).not.toContain("write_file");
    expect(toolNames(plan)).not.toContain("edit_file");
    expect(toolNames(plan)).toEqual(toolNames(build).filter((n) => n !== "write_file" && n !== "edit_file"));
    // системный промпт и вся прежняя история — те же байты (кэш prefill по истории цел); режим — сообщением
    const before = build?.messages ?? [];
    expect(plan?.messages.slice(0, before.length)).toEqual(before);
    const k = plan?.messages.findIndex((m) => m.content === MODE_TEXT.plan) ?? -1;
    expect(k).toBeGreaterThan(before.length - 1);
    expect(s.items().filter((x) => x.type === "modeSwitch")).toHaveLength(1);
  });

  it("в plan запись по памяти отклоняется, файл не создаётся; bash — только с одобрением", async () => {
    const s = setup();
    s.store.setThreadMode(s.thread.id, "plan");
    await s.turn("план", [
      { toolCalls: [call("write_file", { path: join(s.ws, "a.txt"), content: "x" })] },
      { toolCalls: [call("bash", { command: "ls" })] },
      { text: "план" },
    ]);
    const [w, b] = s.calls();
    expect(w).toMatchObject({ status: "failed", content: MSG_PLAN_BLOCKED });
    expect(existsSync(join(s.ws, "a.txt"))).toBe(false);
    expect(s.asked()).toBe(1); // без режима plan у этого хоста bash не спрашивается
    expect(b?.status).toBe("failed");
  });

  it("возврат в build: снова все инструменты и сообщение о сборке; build по умолчанию — без сообщения", async () => {
    const s = setup();
    await s.turn("1", [{ text: "ок" }]);
    expect(s.items().some((x) => x.type === "modeSwitch")).toBe(false);
    s.store.setThreadMode(s.thread.id, "plan");
    await s.turn("2", [{ text: "ок" }]);
    s.store.setThreadMode(s.thread.id, "build");
    await s.turn("3", [{ text: "ок" }]);
    expect(s.items().flatMap((x) => (x.type === "modeSwitch" ? [x.mode] : []))).toEqual(["plan", "build"]);
    expect(toolNames(s.model.requests.at(-1))).toContain("write_file");
    // режим в событиях журнала
    expect(s.store.eventsAfter(s.thread.id, 0).filter((e) => e.type === "thread/modeChanged")).toHaveLength(
      2,
    );
  });

  it("режим, ушедший в резюме компакции, повторяется после резюме", () => {
    const base = { threadId: "t", turnId: "u", createdAt: "2026-12-21T00:00:00.000Z" };
    const items: Item[] = [
      { ...base, id: "a", type: "userMessage", text: "задача" },
      { ...base, id: "m", type: "modeSwitch", mode: "plan", text: MODE_TEXT.plan },
      { ...base, id: "b", type: "agentMessage", text: "старое" },
      { ...base, id: "c", type: "agentMessage", text: "свежее" },
      {
        ...base,
        id: "s",
        type: "compaction",
        kind: "summary",
        keepFrom: "c",
        summary: "резюме",
        tokensBefore: 9,
        tokensAfter: 3,
      },
    ];
    const msgs = buildMessages(
      "SYS",
      items.map((item, i) => ({ item, step: i, done: true })),
    );
    expect(msgs.map((m) => m.content)).toContain(MODE_TEXT.plan);
  });
});

describe("ask_user (P2-07)", () => {
  it("есть только при обработчике и в конце списка; ответ уходит модели", async () => {
    const plain = setup();
    await plain.turn("x", [{ text: "ок" }]);
    expect(toolNames(plain.model.requests[0])).not.toContain(ASK_USER);

    const questions: string[] = [];
    const s = setup({
      askUser: async (req) => {
        questions.push(`${req.question}|${(req.options ?? []).join(",")}`);
        return { answer: "SQLite" };
      },
    });
    await s.turn("сделай базу", [
      { toolCalls: [call(ASK_USER, { question: "Какую базу?", options: ["SQLite", "PostgreSQL"] })] },
      { text: "возьму SQLite" },
    ]);
    expect(toolNames(s.model.requests[0]).at(-1)).toBe(ASK_USER);
    expect(questions).toEqual(["Какую базу?|SQLite,PostgreSQL"]);
    expect(s.calls()[0]).toMatchObject({ status: "completed", content: "Ответ пользователя: SQLite" });
    // следующий шаг видит ответ
    expect(JSON.stringify(s.model.requests[1]?.messages)).toContain("Ответ пользователя: SQLite");
  });

  it("пропуск — модель решает сама; прерывание хода во время вопроса — ход interrupted", async () => {
    const skip = setup({ askUser: async () => ({ skipped: true }) });
    await skip.turn("x", [{ toolCalls: [call(ASK_USER, { question: "?" })] }, { text: "сам" }]);
    expect(skip.calls()[0]?.content).toMatch(/не стал отвечать/);

    const hang = setup({
      askUser: (_r, signal) =>
        new Promise((res) => signal.addEventListener("abort", () => res({ skipped: true }), { once: true })),
    });
    hang.push([{ toolCalls: [call(ASK_USER, { question: "?" })] }, { text: "не должно быть" }]);
    const t = hang.runner.submit(hang.thread.id, { text: "x" });
    await waitUntil(() => hang.calls().some((c) => c.status === "running"));
    hang.runner.interrupt(hang.thread.id);
    await hang.runner.idle();
    expect(hang.store.getTurn(t.turnId)?.status).toBe("interrupted");
    expect(hang.calls()[0]?.status).toBe("failed");
    expect(hang.calls()[0]?.content).toBe(MSG_INTERRUPTED_DURING);
  });
});

describe("RPC: thread/setMode и question/ask (P2-07)", () => {
  it("смена режима — событие; вопрос доходит до клиента и ответ возвращается в ход", async () => {
    const ws = tmp("harness-mode-rpc-");
    let script: Reply[] = [];
    const questions = new QuestionBroker();
    const h = await openHarness({
      baseUrl: "http://127.0.0.1:9/v1",
      dbPath: ":memory:",
      model: "fake",
      client: new FakeModel((_r, i) => script[i] ?? { text: "ок" }),
      toolHost: createToolHost({ sandbox: noSandbox, fileWorker: false }),
      instructions: false,
      askUser: questions.request,
    });
    h.runner.start();
    const server = new RpcServer(h, new ApprovalBroker(), questions);
    const pair = memoryPair();
    server.connect(pair.server);
    const client = new RpcClient(pair.client, { timeoutMs: 5000 });
    const events: DurableEvent[] = [];
    client.onNotification("thread/event", (e) => events.push(e));
    client.onServerRequest("question/ask", (q) => ({ answer: `ответ на «${q.question}»` }));

    const { thread } = await client.request("thread/start", { cwd: ws });
    const r = await client.request("thread/setMode", { threadId: thread.id, mode: "plan" });
    expect(r.thread.mode).toBe("plan");
    await waitUntil(() => events.some((e) => e.type === "thread/modeChanged"));

    script = [{ toolCalls: [call(ASK_USER, { question: "Что важнее?" })] }, { text: "понял" }];
    await client.request("turn/start", { threadId: thread.id, text: "спланируй" });
    await waitUntil(() => events.some((e) => e.type === "turn/completed"));
    const asked = h.store
      .history(thread.id)
      .map((x) => x.item)
      .find((x) => x.type === "toolCall");
    expect(asked).toMatchObject({ content: "Ответ пользователя: ответ на «Что важнее?»" });
    await h.close();
  });
});
