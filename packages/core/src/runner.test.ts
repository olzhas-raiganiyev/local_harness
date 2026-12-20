import { ModelError, REPAIR_NUDGE } from "@harness/model";
import { DurableEvent, type Item, type ItemDelta } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import {
  call,
  deferred,
  echoTool,
  FakeModel,
  type FakeTool,
  makeTools,
  type Reply,
  waitUntil,
} from "./__tests__/fakes.js";
import {
  FINAL_STEP_NOTE,
  MSG_CANCELLED,
  MSG_DECLINED,
  MSG_INTERRUPTED_DURING,
  Runner,
  type RunnerOptions,
} from "./runner.js";
import { SessionStore } from "./store/store.js";

function setup(
  script: ConstructorParameters<typeof FakeModel>[0],
  tools: Record<string, FakeTool> = {},
  extra: Partial<RunnerOptions> = {},
) {
  const store = new SessionStore({ path: ":memory:" });
  const model = new FakeModel(script);
  const host = makeTools({ echo: echoTool, ...tools });
  const runner = new Runner({ store, model, tools: host, systemPrompt: "SYS", ...extra });
  runner.start();
  const thread = store.createThread({ cwd: "/work", model: "fake-model" });
  const deltas: ItemDelta[] = [];
  runner.onDelta((d) => deltas.push(d));
  const items = () => store.history(thread.id).map((h) => h.item);
  const toolItems = () =>
    items().filter((i): i is Extract<Item, { type: "toolCall" }> => i.type === "toolCall");
  return { store, model, host, runner, thread, deltas, items, toolItems };
}

describe("Runner: базовый ход", () => {
  it("текстовый ответ: журнал событий полный и по порядку, дельты эфемерны", async () => {
    const { store, runner, thread, deltas, model } = setup([
      { text: "Привет, чем помочь?", reasoning: "хм" },
    ]);
    const { turnId } = runner.submit(thread.id, { text: "привет" });
    await runner.idle();
    const events = store.eventsAfter(thread.id, 0);
    for (const ev of events) DurableEvent.parse(ev);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    expect(
      events.map((e) => (e.type.startsWith("item/") && "item" in e ? `${e.type}:${e.item.type}` : e.type)),
    ).toEqual([
      "thread/started",
      "turn/queued",
      "turn/started",
      "item/started:userMessage",
      "item/completed:userMessage",
      "item/started:reasoning",
      "item/started:agentMessage",
      "item/completed:reasoning",
      "item/completed:agentMessage",
      "turn/completed",
    ]);
    expect(store.getTurn(turnId)?.status).toBe("completed");
    expect(
      deltas
        .filter((d) => d.kind === "text")
        .map((d) => d.text)
        .join(""),
    ).toBe("Привет, чем помочь?");
    expect(model.requests[0]?.messages).toEqual([
      { role: "system", content: "SYS" },
      { role: "user", content: "привет" },
    ]);
  });

  it("вызов инструмента: статус running на диске ДО выполнения, результат уходит модели", async () => {
    let seenStatus: string | undefined;
    const probe: FakeTool = {
      run: async (_args, ctx) => {
        const h = ctx && setupRef.store?.history(ctx.threadId).find((x) => x.item.type === "toolCall");
        seenStatus = h?.item.type === "toolCall" ? h.item.status : undefined;
        ctx.onOutput("живой вывод");
        return { content: "probe ok", fileChanges: [{ path: "src/a.ts", kind: "modify", diff: "@@" }] };
      },
    };
    const setupRef: { store?: SessionStore } = {};
    const s = setup([{ text: "Проверю", toolCalls: [call("probe", {}, "c1")] }, { text: "Готово" }], {
      probe,
    });
    setupRef.store = s.store;
    s.runner.submit(s.thread.id, { text: "проверь" });
    await s.runner.idle();
    expect(seenStatus).toBe("running");
    expect(s.toolItems()[0]).toMatchObject({ status: "completed", content: "probe ok", callId: "c1" });
    expect(s.items().find((i) => i.type === "fileChange")).toMatchObject({
      path: "/work/src/a.ts",
      kind: "modify",
    });
    expect(s.deltas.some((d) => d.kind === "toolOutput" && d.text === "живой вывод")).toBe(true);
    const second = s.model.requests[1]?.messages ?? [];
    expect(second.slice(-2)).toEqual([
      { role: "assistant", content: "Проверю", toolCalls: [{ id: "c1", name: "probe", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: "probe ok" },
    ]);
  });

  it("невалидные аргументы и неизвестный инструмент → failed с подсказкой, ход продолжается", async () => {
    const s = setup([
      {
        toolCalls: [
          call("echo", {}, "c1"),
          call("nope", {}, "c2"),
          { id: "c3", name: "echo", arguments: "{oops" },
        ],
      },
      { text: "Исправлюсь" },
    ]);
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    const [a, b, c] = s.toolItems();
    expect(a).toMatchObject({ status: "failed" });
    expect(a?.content).toMatch(/Не хватает аргументов text/);
    expect(b?.content).toMatch(/Нет инструмента «nope»/);
    expect(c?.content).toMatch(/невалидный JSON/);
    expect(s.host.calls).toHaveLength(0);
    expect(s.store.listTurns(s.thread.id)[0]?.status).toBe("completed");
  });

  it("ошибка инструмента и длинный вывод обрезаются для модели", async () => {
    const s = setup(
      [{ toolCalls: [call("boom", {}, "c1"), call("big", {}, "c2")] }, { text: "ok" }],
      {
        boom: { run: async () => Promise.reject(new Error("диск полон")) },
        big: { run: async () => ({ content: "x".repeat(10_000) }) },
      },
      { outputLimit: 100 },
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    const [boom, big] = s.toolItems();
    expect(boom).toMatchObject({ status: "failed", content: "Ошибка инструмента: диск полон" });
    expect(big?.content?.length).toBeLessThan(200);
    expect(big?.content).toMatch(/обрезано/);
  });
});

describe("Runner: ремонт и лимиты", () => {
  it("вызов, напечатанный текстом, восстанавливается и выполняется", async () => {
    const s = setup([
      { text: '<tool_call>{"name":"echo","arguments":{"text":"hi"}}</tool_call>' },
      { text: "Готово" },
    ]);
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    expect(s.toolItems()[0]).toMatchObject({ repaired: true, status: "completed", content: "echo: hi" });
    const assistant = s.model.requests[1]?.messages.find((m) => m.role === "assistant");
    expect(assistant).toMatchObject({ content: null });
  });

  it("похоже на вызов, но не разобрать → один пинок REPAIR_NUDGE, без записи в журнал", async () => {
    const s = setup([{ text: "<tool_call>сломано</tool_call>" }, { text: "Вот ответ" }]);
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    expect(s.model.requests).toHaveLength(2);
    expect(s.model.requests[1]?.messages.at(-1)).toEqual({ role: "user", content: REPAIR_NUDGE });
    expect(s.items().filter((i) => i.type === "userMessage")).toHaveLength(1);
  });

  it("лимит шагов: на последнем toolChoice=none и просьба подвести итог", async () => {
    const s = setup(
      (_req, i): Reply => (i < 5 ? { toolCalls: [call("echo", { text: String(i) })] } : { text: "итог" }),
      {},
      { maxSteps: 3 },
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    expect(s.model.requests).toHaveLength(3);
    const last = s.model.requests[2];
    expect(last?.toolChoice).toBe("none");
    expect(last?.tools?.length).toBeGreaterThan(0);
    expect(last?.messages.at(-1)).toEqual({ role: "user", content: FINAL_STEP_NOTE });
    expect(s.host.calls).toHaveLength(2);
    expect(s.store.listTurns(s.thread.id)[0]?.status).toBe("completed");
  });

  it("ошибка модели → ход failed, следующий ход работает", async () => {
    const s = setup([
      { error: new ModelError("http", "500 Internal", { status: 500 }) },
      { text: "теперь ok" },
    ]);
    const a = s.runner.submit(s.thread.id, { text: "1" });
    await s.runner.idle();
    expect(s.store.getTurn(a.turnId)).toMatchObject({ status: "failed", error: "http: 500 Internal" });
    const b = s.runner.submit(s.thread.id, { text: "2" });
    await s.runner.idle();
    expect(s.store.getTurn(b.turnId)?.status).toBe("completed");
  });
});

describe("Runner: прерывание, очередь, steer", () => {
  it("прерывание во время стрима: частичный текст сохранён, ход interrupted", async () => {
    const s = setup([{ text: "Начинаю длинный ответ", hang: true }]);
    const { turnId } = s.runner.submit(s.thread.id, { text: "x" });
    await waitUntil(() => s.deltas.length > 2);
    expect(s.runner.interrupt(s.thread.id)).toBe(true);
    await s.runner.idle();
    expect(s.store.getTurn(turnId)?.status).toBe("interrupted");
    const msg = s.items().find((i) => i.type === "agentMessage");
    expect(msg?.type === "agentMessage" && msg.text.length).toBeGreaterThan(0);
    expect(s.store.history(s.thread.id).every((h) => h.done)).toBe(true);
  });

  it("прерывание зависшего инструмента: ход не ждёт его, вызов failed", async () => {
    const s = setup([{ toolCalls: [call("stuck", {}, "c1"), call("echo", { text: "a" }, "c2")] }], {
      stuck: { run: () => new Promise(() => {}) },
    });
    const { turnId } = s.runner.submit(s.thread.id, { text: "x" });
    await waitUntil(() => s.host.calls.length === 1);
    s.runner.interrupt(s.thread.id, turnId);
    await s.runner.idle();
    const [stuck, echo] = s.toolItems();
    expect(stuck).toMatchObject({ status: "failed", content: MSG_INTERRUPTED_DURING });
    expect(echo).toMatchObject({ status: "failed" });
    expect(s.host.calls).toHaveLength(1);
    expect(s.store.getTurn(turnId)?.status).toBe("interrupted");
  });

  it("queue: ходы идут строго по очереди; ход из очереди можно снять", async () => {
    const gate = deferred();
    const s = setup([{ text: "первый", waitFor: gate.promise }, { text: "второй" }]);
    const a = s.runner.submit(s.thread.id, { text: "1" });
    const b = s.runner.submit(s.thread.id, { text: "2" });
    const c = s.runner.submit(s.thread.id, { text: "3" });
    await waitUntil(() => s.store.getTurn(a.turnId)?.status === "running");
    expect(s.store.getTurn(b.turnId)?.status).toBe("queued");
    expect(s.runner.interrupt(s.thread.id, c.turnId)).toBe(true);
    gate.resolve();
    await s.runner.idle();
    expect(s.store.listTurns(s.thread.id).map((t) => t.status)).toEqual([
      "completed",
      "completed",
      "interrupted",
    ]);
    expect(s.model.requests).toHaveLength(2);
  });

  it("steer вливается в идущий ход на границе шага", async () => {
    const gate = deferred();
    const s = setup([{ toolCalls: [call("wait", {}, "c1")] }, { text: "учёл" }], {
      wait: {
        run: async () => {
          await gate.promise;
          return { content: "done" };
        },
      },
    });
    const a = s.runner.submit(s.thread.id, { text: "делай" });
    await waitUntil(() => s.host.calls.length === 1);
    const b = s.runner.submit(s.thread.id, { text: "и ещё тесты", mode: "steer" });
    expect(b.turnId).toBe(a.turnId);
    gate.resolve();
    await s.runner.idle();
    const msgs = s.model.requests[1]?.messages ?? [];
    expect(msgs.at(-1)).toEqual({ role: "user", content: "и ещё тесты" });
    expect(s.store.listTurns(s.thread.id)).toHaveLength(1);
  });

  it("steer, пришедший пока модель пишет финальный ответ, получает ещё один шаг", async () => {
    const gate = deferred();
    const s = setup([{ text: "финал", waitFor: gate.promise }, { text: "ответ на поправку" }]);
    const a = s.runner.submit(s.thread.id, { text: "x" });
    await waitUntil(() => s.store.getTurn(a.turnId)?.status === "running");
    s.runner.submit(s.thread.id, { text: "поправка", mode: "steer" });
    gate.resolve();
    await s.runner.idle();
    expect(s.model.requests).toHaveLength(2);
    expect(s.store.getTurn(a.turnId)?.status).toBe("completed");
  });
});

describe("Runner: одобрения", () => {
  const guarded = (rule?: string): FakeTool => ({
    parameters: echoTool.parameters ?? {},
    run: echoTool.run,
    approval: () => ({ kind: "command", summary: "bash: rm -rf build", ...(rule ? { rule } : {}) }),
  });

  it("accept → выполняется; decline → failed без выполнения; без клиента → decline", async () => {
    const decisions = ["accept", "decline"] as const;
    let i = 0;
    const asked: string[] = [];
    const s = setup(
      [{ toolCalls: [call("rm", { text: "1" }), call("rm", { text: "2" })] }, { text: "ok" }],
      { rm: guarded() },
      {
        requestApproval: async (req) => {
          asked.push(req.requestId);
          return decisions[i++] ?? "decline";
        },
      },
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    expect(asked).toHaveLength(2);
    const [a, b] = s.toolItems();
    expect(a?.status).toBe("completed");
    expect(b).toMatchObject({ status: "failed", content: MSG_DECLINED });
    const events = s.store.eventsAfter(s.thread.id, 0).filter((e) => e.type === "approval/resolved");
    expect(events.map((e) => (e.type === "approval/resolved" ? e.decision : ""))).toEqual([
      "accept",
      "decline",
    ]);

    const none = setup([{ toolCalls: [call("rm", { text: "1" })] }, { text: "ok" }], { rm: guarded() });
    none.runner.submit(none.thread.id, { text: "x" });
    await none.runner.idle();
    expect(none.toolItems()[0]).toMatchObject({ status: "failed", content: MSG_DECLINED });
  });

  it("acceptForSession запоминает правило; cancel прерывает ход", async () => {
    let asked = 0;
    const s = setup(
      [{ toolCalls: [call("rm", { text: "1" }), call("rm", { text: "2" })] }, { text: "ok" }],
      { rm: guarded("bash:rm") },
      {
        requestApproval: async () => {
          asked++;
          return "acceptForSession";
        },
      },
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    expect(asked).toBe(1);
    expect(s.host.calls).toHaveLength(2);

    const c = setup(
      [{ toolCalls: [call("rm", { text: "1" })] }, { text: "не должно быть" }],
      { rm: guarded() },
      {
        requestApproval: async () => "cancel",
      },
    );
    const { turnId } = c.runner.submit(c.thread.id, { text: "x" });
    await c.runner.idle();
    expect(c.toolItems()[0]).toMatchObject({ status: "failed", content: MSG_CANCELLED });
    expect(c.store.getTurn(turnId)?.status).toBe("interrupted");
    expect(c.model.requests).toHaveLength(1);
  });

  it("прерывание во время ожидания одобрения → cancel", async () => {
    const s = setup(
      [{ toolCalls: [call("rm", { text: "1" })] }],
      { rm: guarded() },
      {
        requestApproval: () => new Promise(() => {}),
      },
    );
    const { turnId } = s.runner.submit(s.thread.id, { text: "x" });
    await waitUntil(() => s.items().some((i) => i.type === "approvalRequest"));
    s.runner.interrupt(s.thread.id);
    await s.runner.idle();
    expect(s.items().find((i) => i.type === "approvalRequest")).toMatchObject({ decision: "cancel" });
    expect(s.store.getTurn(turnId)?.status).toBe("interrupted");
  });
});
