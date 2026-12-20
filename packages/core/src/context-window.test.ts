import { describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools } from "./__tests__/fakes.js";
import { estimatePromptTokens, Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";

function run(contextWindow: number | undefined, script: ConstructorParameters<typeof FakeModel>[0]) {
  const store = new SessionStore({ path: ":memory:" });
  const model = new FakeModel(script);
  const runner = new Runner({
    store,
    model,
    tools: makeTools({ echo: echoTool }),
    systemPrompt: "SYS",
    ...(contextWindow ? { contextWindow } : {}),
  });
  runner.start();
  const thread = store.createThread({ cwd: "/work", model: "fake" });
  return { store, model, runner, thread };
}

describe("окно контекста (P2-02)", () => {
  it("оценка токенов растёт с длиной промпта", () => {
    const small = estimatePromptTokens({ messages: [{ role: "user", content: "a" }] });
    const big = estimatePromptTokens({ messages: [{ role: "user", content: "a".repeat(3000) }] });
    expect(big - small).toBeGreaterThanOrEqual(999);
  });

  it("промпт вырос больше окна — ход failed с context_overflow, ответ на переполненный шаг не засчитан", async () => {
    const long = "x".repeat(3000);
    const { store, model, runner, thread } = run(600, [
      { toolCalls: [call("echo", { text: long })] },
      { toolCalls: [call("echo", { text: "ещё" })] },
      { text: "готово" },
    ]);
    runner.submit(thread.id, { text: "сделай" });
    await runner.idle();
    const turn = store.listTurns(thread.id)[0];
    expect(turn?.status).toBe("failed");
    expect(turn?.error).toMatch(/^context_overflow: промпт \d+ токенов > окно 600$/);
    // второй шаг (с длинным результатом в промпте) вызвал переполнение: его вызовы не выполнялись
    expect(model.requests).toHaveLength(2);
    const calls = store.history(thread.id).filter((h) => h.item.type === "toolCall");
    expect(calls).toHaveLength(1);
  });

  it("без окна и с большим окном — ход завершается как обычно", async () => {
    for (const w of [undefined, 1_000_000]) {
      const { store, runner, thread } = run(w, [
        { toolCalls: [call("echo", { text: "x".repeat(3000) })] },
        { text: "ок" },
      ]);
      runner.submit(thread.id, { text: "сделай" });
      await runner.idle();
      expect(store.listTurns(thread.id)[0]?.status).toBe("completed");
    }
  });
});
