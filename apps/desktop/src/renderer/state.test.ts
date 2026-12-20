import type { DurableEvent, Item, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { activeTurn, addApproval, applyDelta, applyEvent, emptyView, itemText } from "./state.js";

const at = "2026-12-20T00:00:00.000Z";
const thread: Thread = {
  id: "thr",
  title: "t",
  cwd: "/w",
  model: "m",
  createdAt: at,
  updatedAt: at,
  archived: false,
};
let seq = 0;
const ev = (e: Record<string, unknown>) => ({ seq: ++seq, threadId: "thr", at, ...e }) as DurableEvent;
const base = { threadId: "thr", turnId: "u1", createdAt: at };
const agent: Item = { ...base, id: "i1", type: "agentMessage", text: "" };
const tool: Item = {
  ...base,
  id: "i2",
  type: "toolCall",
  callId: "c",
  tool: "bash",
  arguments: "{}",
  status: "pending",
};

describe("state", () => {
  it("события строят таймлайн; дубли по seq игнорируются (replay + живой поток)", () => {
    seq = 0;
    let v = emptyView(thread);
    const e1 = ev({ type: "turn/queued", turnId: "u1", mode: "queue", text: "x" });
    const e2 = ev({ type: "turn/started", turnId: "u1" });
    const e3 = ev({ type: "item/started", item: agent });
    for (const e of [e1, e2, e3, e2, e3]) v = applyEvent(v, e);
    expect(v.order).toEqual(["i1"]);
    expect(v.lastSeq).toBe(3);
    expect(activeTurn(v)?.status).toBe("running");
  });

  it("дельты копят живой текст и вывод; после item/completed — финальный текст", () => {
    seq = 0;
    let v = emptyView(thread);
    v = applyEvent(v, ev({ type: "item/started", item: agent }));
    v = applyEvent(v, ev({ type: "item/started", item: tool }));
    v = applyDelta(v, { threadId: "thr", turnId: "u1", itemId: "i1", kind: "text", text: "При" });
    v = applyDelta(v, { threadId: "thr", turnId: "u1", itemId: "i1", kind: "text", text: "вет" });
    v = applyDelta(v, { threadId: "thr", turnId: "u1", itemId: "i2", kind: "toolOutput", text: "out" });
    expect(itemText(v.items.i1 as never)).toBe("Привет");
    expect(v.items.i2?.output).toBe("out");
    v = applyEvent(v, ev({ type: "item/completed", item: { ...agent, text: "Привет!" } }));
    expect(itemText(v.items.i1 as never)).toBe("Привет!");
    // дельта после завершения не портит текст
    v = applyDelta(v, { threadId: "thr", turnId: "u1", itemId: "i1", kind: "text", text: "мусор" });
    expect(itemText(v.items.i1 as never)).toBe("Привет!");
  });

  it("одобрения: висят до approval/resolved или конца хода", () => {
    seq = 0;
    let v = emptyView(thread);
    const req = {
      threadId: "thr",
      turnId: "u1",
      itemId: "i3",
      requestId: "apr1",
      action: { kind: "command" as const, summary: "bash: ls" },
    };
    v = addApproval(v, req);
    expect(Object.keys(v.approvals)).toEqual(["apr1"]);
    v = applyEvent(v, ev({ type: "approval/resolved", requestId: "apr1", decision: "accept" }));
    expect(v.approvals).toEqual({});
    v = addApproval(v, { ...req, requestId: "apr2" });
    v = applyEvent(v, ev({ type: "turn/completed", turnId: "u1", status: "interrupted" }));
    expect(v.approvals).toEqual({});
    expect(activeTurn(v)).toBeUndefined();
  });
});
