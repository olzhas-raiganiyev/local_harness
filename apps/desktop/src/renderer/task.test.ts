import type { Item } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { taskView } from "./task.js";

const base = {
  id: "i1",
  threadId: "t1",
  turnId: "u1",
  createdAt: "2026-12-21T00:00:00.000Z",
  type: "toolCall" as const,
  callId: "c1",
  tool: "task",
  arguments: JSON.stringify({ description: "найти таймаут", prompt: "…" }),
};

describe("карточка субагента (P2-08)", () => {
  it("пока работает — живой трейс из дельт; после — трейс и отчёт из результата", () => {
    const running = { ...base, status: "running" } as Extract<Item, { type: "toolCall" }>;
    const live = taskView(running, "→ glob **/*.yaml\n→ read_file conf/api.yaml\n");
    expect(live).toMatchObject({
      description: "найти таймаут",
      trace: ["glob **/*.yaml", "read_file conf/api.yaml"],
      meta: "работает… вызовов 2",
      report: "",
    });
    const done = {
      ...base,
      status: "completed",
      content: "Отчёт субагента explore «найти таймаут» (шагов 3, вызовов 2):\nТаймаут 30 с, conf/api.yaml:4",
      metadata: { steps: 3, toolCalls: 2, trace: ["glob **/*.yaml", "read_file conf/api.yaml"] },
    } as Extract<Item, { type: "toolCall" }>;
    expect(taskView(done, "")).toMatchObject({
      meta: "шагов 3 · вызовов 2",
      trace: ["glob **/*.yaml", "read_file conf/api.yaml"],
      report: "Таймаут 30 с, conf/api.yaml:4",
    });
  });
});
