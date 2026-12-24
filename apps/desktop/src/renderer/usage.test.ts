import type { DurableEvent, Item } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { amount, usageText, usageTitle } from "./format.js";
import { applyEvent, emptyView, type ThreadView, waitedMs } from "./state.js";
import { buildTimeline } from "./timeline.js";

const at = (s: number) => new Date(Date.parse("2026-12-24T10:00:00.000Z") + s * 1000).toISOString();
const usage = { read: 12_400, written: 840, sent: 96_000 };

/** Ход: начался на 0 с, на 10-й спросил разрешение, на 40-й получил ответ, закончился на 100-й. */
function view(done: boolean, withUsage = true): ThreadView {
  const base = { threadId: "thr", turnId: "u1" };
  const user = { ...base, id: "m", type: "userMessage", text: "сделай", createdAt: at(0) } as Item;
  const ask = {
    ...base,
    id: "a",
    type: "approvalRequest",
    createdAt: at(10),
    decision: "accept",
  } as unknown as Item;
  const events: [number, object][] = [
    [0, { type: "turn/started", turnId: "u1" }],
    [0, { type: "item/completed", item: user }],
    [10, { type: "item/started", item: ask }],
    [40, { type: "item/completed", item: ask }],
  ];
  if (done)
    events.push([
      100,
      { type: "turn/completed", turnId: "u1", status: "completed", ...(withUsage ? { usage } : {}) },
    ]);
  const thread = {
    id: "thr",
    title: "",
    cwd: "/x",
    model: "m",
    createdAt: at(0),
    updatedAt: at(0),
    archived: false,
  };
  return events.reduce(
    (v, [s, e], i) => applyEvent(v, { seq: i + 1, threadId: "thr", at: at(s), ...e } as DurableEvent),
    emptyView(thread),
  );
}

describe("время и токены запроса (U-01)", () => {
  it("числа читаются с одного взгляда", () => {
    expect([0, 840, 1234, 12_400, 128_300, 999_700, 1_440_000].map(amount)).toEqual([
      "0",
      "840",
      "1,2 тыс.",
      "12,4 тыс.",
      "128 тыс.",
      "1 млн",
      "1,4 млн",
    ]);
    expect(usageText(usage)).toBe("токены: 12,4 тыс. прочитано, 840 написано");
    expect(usageTitle(usage).split("\n")).toHaveLength(3);
  });

  it("после хода стоит итог; ожидание человека во время не входит", () => {
    expect(buildTimeline(view(true)).at(-1)).toEqual({ type: "spent", id: "u1", ms: 70_000, usage });
  });

  it("пока ход идёт или токены неизвестны, итога нет", () => {
    expect(buildTimeline(view(false)).some((b) => b.type === "spent")).toBe(false);
    expect(waitedMs(view(false), "u1")).toBe(30_000);
    expect(buildTimeline(view(true, false)).some((b) => b.type === "spent")).toBe(false);
  });
});
