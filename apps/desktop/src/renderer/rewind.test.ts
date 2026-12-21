import type { DurableEvent, Item, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { applyEvent, emptyView } from "./state.js";

const AT = "2026-12-21T00:00:00.000Z";
const thread: Thread = {
  id: "t1",
  title: "x",
  cwd: "/w",
  model: "m",
  createdAt: AT,
  updatedAt: AT,
  archived: false,
};
const msg = (id: string, turnId: string, text: string): Item => ({
  id,
  threadId: "t1",
  turnId,
  createdAt: AT,
  type: "userMessage",
  text,
});

describe("thread/rewound в UI (P2-05)", () => {
  it("элемент и всё после него уходят, ходы без элементов — тоже; события до отката не возвращаются", () => {
    let seq = 0;
    const ev = (e: Record<string, unknown>) => ({ seq: ++seq, threadId: "t1", at: AT, ...e }) as DurableEvent;
    const events: DurableEvent[] = [
      ev({ type: "turn/started", turnId: "u1" }),
      ev({ type: "item/completed", item: msg("i1", "u1", "раз") }),
      ev({ type: "turn/completed", turnId: "u1", status: "completed" }),
      ev({ type: "turn/started", turnId: "u2" }),
      ev({ type: "item/completed", item: msg("i2", "u2", "два") }),
      ev({ type: "turn/completed", turnId: "u2", status: "completed" }),
      ev({ type: "thread/rewound", itemId: "i2" }),
    ];
    const v = events.reduce(applyEvent, emptyView(thread));
    expect(v.order).toEqual(["i1"]);
    expect(Object.keys(v.items)).toEqual(["i1"]);
    expect(Object.keys(v.turns)).toEqual(["u1"]);
    // повторный replay тех же событий (переподключение) ничего не меняет
    expect(events.reduce(applyEvent, v)).toBe(v);
  });
});
