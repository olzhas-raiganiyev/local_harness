import type { DurableEvent } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { averageSpeed, EFFORTS, speedText, usageTitle } from "./format.js";
import { applyEvent, emptyView, lastUsage } from "./state.js";

const thread = {
  id: "thr",
  title: "",
  cwd: "/x",
  model: "m",
  createdAt: "2026-12-26T10:00:00.000Z",
  updatedAt: "2026-12-26T10:00:00.000Z",
  archived: false,
};
const event = (seq: number, e: object) =>
  ({ seq, threadId: "thr", at: "2026-12-26T10:00:00.000Z", ...e }) as DurableEvent;
const usage = { read: 1000, written: 250, sent: 1000 };

describe("скорость (D-087)", () => {
  it("средняя — по времени письма, а не по всему ходу", () => {
    expect(averageSpeed({ ...usage, writeMs: 10_000 })).toBe(25);
    expect(usageTitle({ ...usage, writeMs: 10_000 })).toContain("Модель писала: 10 с");
  });

  it("у старых ходов и ответов из пары слов её нет", () => {
    expect(averageSpeed(undefined)).toBeUndefined();
    expect(averageSpeed(usage)).toBeUndefined();
    expect(averageSpeed({ ...usage, written: 3, writeMs: 2000 })).toBeUndefined();
  });

  it("подпись: целое число, у медленной модели — с десятыми", () => {
    expect(speedText(24.6)).toBe("25\u00a0ток/с");
    expect(speedText(3.14)).toBe("3,1\u00a0ток/с");
  });

  it("после перезапуска берётся последний ход, у которого она известна", () => {
    let v = emptyView(thread);
    v = applyEvent(v, event(1, { type: "turn/started", turnId: "a" }));
    v = applyEvent(v, event(2, { type: "turn/completed", turnId: "a", status: "completed", usage }));
    v = applyEvent(v, event(3, { type: "turn/started", turnId: "b" }));
    expect(lastUsage(v)).toEqual(usage);
  });
});

it("режим рассуждений меняется событием, и у каждого есть название", () => {
  const v = applyEvent(emptyView(thread), event(1, { type: "thread/effortChanged", effort: "low" }));
  expect(v.thread.effort).toBe("low");
  expect(new Set(Object.values(EFFORTS).map((e) => e.label)).size).toBe(6);
});
