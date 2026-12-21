import type { DurableEvent, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { addQuestion, applyEvent, emptyView, questionFor, removeQuestion } from "./state.js";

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
const ev = (seq: number, e: Record<string, unknown>) =>
  ({ seq, threadId: "t1", at: AT, ...e }) as DurableEvent;

describe("UI: режим и вопросы агента (P2-07)", () => {
  it("thread/modeChanged меняет режим треда", () => {
    const v = applyEvent(emptyView(thread), ev(1, { type: "thread/modeChanged", mode: "plan" }));
    expect(v.thread.mode).toBe("plan");
  });

  it("вопрос: виден у своего элемента, ответ убирает, конец хода снимает висящие", () => {
    const q = { threadId: "t1", turnId: "u1", itemId: "i1", requestId: "qst_1", question: "Какую базу?" };
    let v = addQuestion(emptyView(thread), q);
    expect(questionFor(v, "i1")).toEqual(q);
    expect(questionFor(v, "i2")).toBeUndefined();
    expect(addQuestion(v, { ...q, threadId: "t2" })).toBe(v); // чужой тред
    expect(questionFor(removeQuestion(v, "qst_1"), "i1")).toBeUndefined();
    v = applyEvent(v, ev(1, { type: "turn/completed", turnId: "u1", status: "interrupted" }));
    expect(v.questions).toEqual({});
  });
});
