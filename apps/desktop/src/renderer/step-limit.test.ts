import type { DurableEvent, Item, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { applyEvent, emptyView, type ThreadView } from "./state.js";
import { buildTimeline } from "./timeline.js";

const at = "2026-12-26T10:00:00.000Z";
const thread: Thread = {
  id: "thr",
  title: "t",
  cwd: "/w",
  model: "m",
  createdAt: at,
  updatedAt: at,
  archived: false,
};

function feed() {
  let seq = 0;
  let v: ThreadView = emptyView(thread);
  const ev = (e: Record<string, unknown>) => {
    v = applyEvent(v, { seq: ++seq, threadId: "thr", at, ...e } as DurableEvent);
  };
  const item = (turnId: string, i: Record<string, unknown>) => {
    const full = { threadId: "thr", turnId, createdAt: at, ...i } as Item;
    ev({ type: "item/started", item: full });
    ev({ type: "item/completed", item: full });
  };
  return {
    ev,
    turn(id: string, over: Record<string, unknown> = {}) {
      ev({ type: "turn/started", turnId: id });
      item(id, { id: `${id}-m`, type: "userMessage", text: "Сравни цены" });
      item(id, { id: `${id}-a`, type: "agentMessage", text: "Успел две из трёх" });
      ev({ type: "turn/completed", turnId: id, status: "completed", ...over });
    },
    limits: () => buildTimeline(v).filter((b) => b.type === "limit"),
    last: () => buildTimeline(v).at(-1),
  };
}

const usage = { read: 10, written: 5, cached: 0, steps: 3 };

describe("карточка «Закончились шаги» (P6-01)", () => {
  it("стоит последней, под итогом хода, и предлагает продолжить", () => {
    const f = feed();
    f.turn("u1", { limit: 60, usage });
    expect(f.last()).toEqual({ type: "limit", id: "u1", steps: 60, newest: true });
  });

  it("ход, который закончил сам, её не показывает", () => {
    const f = feed();
    f.turn("u1", { usage });
    expect(f.limits()).toEqual([]);
  });

  it("человек уже написал дальше — даже если сообщение в очереди: кнопки нет, отметка остаётся", () => {
    const f = feed();
    f.turn("u1", { limit: 60 });
    f.ev({ type: "turn/queued", turnId: "u2", mode: "queue", text: "Продолжай" });
    expect(f.limits()).toMatchObject([{ id: "u1", newest: false }]);
    f.turn("u2", { limit: 60 });
    expect(f.limits()).toMatchObject([
      { id: "u1", newest: false },
      { id: "u2", newest: true },
    ]);
  });

  it("откат к следующему сообщению возвращает кнопку, откат внутрь хода убирает отметку", () => {
    const f = feed();
    f.turn("u1", { limit: 60 });
    f.turn("u2");
    f.ev({ type: "thread/rewound", itemId: "u2-m" });
    expect(f.limits()).toMatchObject([{ id: "u1", newest: true }]);
    f.ev({ type: "thread/rewound", itemId: "u1-a" });
    expect(f.limits()).toEqual([]);
  });
});
