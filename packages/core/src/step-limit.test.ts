import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelError } from "@harness/model";
import { DurableEvent } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools, type Reply } from "./__tests__/fakes.js";
import { FINAL_STEP_NOTE, Runner, type RunnerOptions, STEPS_BACK_NOTE } from "./runner.js";
import { APP_MAX_STEPS, startDaemon } from "./server/daemon.js";
import { SessionStore } from "./store/store.js";

/** Модель, которой всегда мало: зовёт инструмент, пока их не отключат. */
const greedy = (after: Reply = { text: "Доделал" }, limit = 3) => {
  let steps = 0;
  return (): Reply => {
    steps++;
    if (steps < limit) return { toolCalls: [call("echo", { text: `цена ${steps}` })] };
    return steps === limit ? { text: "Инструменты больше недоступны. Успел две цены из трёх." } : after;
  };
};

function setup(
  script: ConstructorParameters<typeof FakeModel>[0],
  extra: Partial<RunnerOptions> = { maxSteps: 3 },
) {
  const store = new SessionStore({ path: ":memory:" });
  const model = new FakeModel(script);
  const runner = new Runner({
    store,
    model,
    tools: makeTools({ echo: echoTool }),
    systemPrompt: "SYS",
    ...extra,
  });
  runner.start();
  const thread = store.createThread({ cwd: "/work", model: "fake-model" });
  const send = async (text: string) => {
    const { turnId } = runner.submit(thread.id, { text });
    await runner.idle();
    return turnId;
  };
  const limits = (id = thread.id) =>
    store
      .eventsAfter(id, 0)
      .map((e) => DurableEvent.parse(e))
      .flatMap((e) => (e.type === "turn/completed" ? [e.limit] : []));
  return { store, model, runner, thread, send, limits };
}

describe("лимит шагов (P6-01)", () => {
  it("ход, который остановил лимит, помечен; закончил сам — нет", async () => {
    const s = setup(greedy());
    await s.send("Сравни цены");
    await s.send("Продолжай");
    expect(s.limits()).toEqual([3, undefined]);
  });

  it("«Продолжай» после лимита: сделанное в запросе, инструменты включены, модели об этом сказано", async () => {
    const s = setup(greedy({ toolCalls: [call("echo", { text: "цена 3" })] }));
    await s.send("Сравни цены");
    expect(s.model.requests.at(-1)?.messages.at(-1)?.content).toBe(FINAL_STEP_NOTE);
    await s.send("Продолжай");
    const next = s.model.requests[3];
    expect(next?.toolChoice).toBe("auto");
    expect(next?.messages.filter((m) => m.role === "tool").map((m) => m.content)).toEqual([
      expect.stringContaining("цена 1"),
      expect.stringContaining("цена 2"),
    ]);
    expect(next?.messages.slice(-2)).toEqual([
      { role: "user", content: "Продолжай" },
      { role: "user", content: STEPS_BACK_NOTE },
    ]);
    // подсказка — только на первом шаге и не остаётся в чате
    expect(JSON.stringify(s.model.requests[4]?.messages)).not.toContain(STEPS_BACK_NOTE);
    expect(JSON.stringify(s.store.history(s.thread.id))).not.toContain(STEPS_BACK_NOTE);
  });

  it("обычный чат и чат, где лимит уже позади, подсказку не получают", async () => {
    const s = setup(greedy());
    await s.send("Сравни цены");
    await s.send("Продолжай");
    await s.send("Спасибо");
    const seen = s.model.requests.map((r) => JSON.stringify(r.messages).includes(STEPS_BACK_NOTE));
    expect(seen).toEqual([false, false, false, true, false]);
  });

  it("модель упала сразу после «Продолжай»: при следующей попытке подсказка снова есть", async () => {
    const script = greedy();
    const s = setup((_r, i) =>
      i === 3 ? { error: new ModelError("http", "500", { status: 500 }) } : script(),
    );
    await s.send("Сравни цены");
    const failed = await s.send("Продолжай");
    expect(s.store.getTurn(failed)?.status).toBe("failed");
    await s.send("Продолжай");
    expect(s.model.requests.at(-1)?.messages.at(-1)?.content).toBe(STEPS_BACK_NOTE);
    expect(s.limits()).toEqual([3, undefined, undefined]);
  });

  it("ветка чата помнит лимит; ветка от середины хода — нет", async () => {
    const s = setup(greedy());
    await s.send("Сравни цены");
    expect(s.limits(s.store.forkThread(s.thread.id).id)).toEqual([3]);
    const last = s.store.history(s.thread.id).at(-1)?.item.id;
    expect(s.limits(s.store.forkThread(s.thread.id, last).id)).toEqual([undefined]);
  });

  it("в приложении 60 шагов", async () => {
    expect(APP_MAX_STEPS).toBe(60);
    const home = mkdtempSync(join(tmpdir(), "harness-steps-"));
    const client = new FakeModel((_r, i) =>
      i < 200 ? { toolCalls: [call("glob", { pattern: `*.${i}` })] } : {},
    );
    const d = await startDaemon({
      home,
      baseUrl: "http://127.0.0.1:9/v1",
      model: "fake",
      harness: { client },
    });
    try {
      const { store, runner } = d.harness;
      const t = store.createThread({ cwd: home, model: "fake" });
      runner.submit(t.id, { text: "Сравни цены" });
      await runner.idle();
      expect(client.requests).toHaveLength(60);
      expect(store.eventsAfter(t.id, 0).at(-1)).toMatchObject({ type: "turn/completed", limit: 60 });
    } finally {
      await d.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });
});
