import type { DurableEvent, Item, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { HarnessStore } from "./connection.js";
import { applyEvent, emptyView, filesTouchedAfter, type ThreadView } from "./state.js";

const AT = "2026-12-26T00:00:00.000Z";
const thread: Thread = {
  id: "t1",
  title: "x",
  cwd: "/w",
  model: "m",
  createdAt: AT,
  updatedAt: AT,
  archived: false,
};
const base = (id: string) => ({ id, threadId: "t1", turnId: "u1", createdAt: AT });
const user = (id: string, text: string, attachments?: string[]): Item => ({
  ...base(id),
  type: "userMessage",
  text,
  ...(attachments ? { attachments } : {}),
});
const snapshot = (id: string, beforeItemId: string, reason: "turn" | "tool"): Item => ({
  ...base(id),
  type: "snapshot",
  beforeItemId,
  reason,
  tree: "a".repeat(40),
});
const viewOf = (items: Item[]): ThreadView =>
  items
    .map((item, k) => ({ seq: k + 1, threadId: "t1", at: AT, type: "item/completed", item }) as DurableEvent)
    .reduce(applyEvent, emptyView(thread));

/** Хранилище окна с ненастоящим демоном: записываем запросы, один из них может не пройти. */
function setup(items: Item[], fail?: string) {
  const calls: [string, unknown][] = [];
  const store = new HarnessStore();
  const request = async (method: string, params: unknown) => {
    calls.push([method, params]);
    if (method === fail) throw new Error("не вышло");
    return {};
  };
  const inner = store as unknown as { client: unknown; snap: object };
  inner.client = { request };
  inner.snap = { ...store.getSnapshot(), currentId: "t1", views: { t1: viewOf(items) } };
  return { store, calls };
}

describe("«Изменить» сообщение (U-03)", () => {
  it("убирает старое сообщение и отправляет новый текст с теми же вложениями; файлы — только по просьбе", async () => {
    const { store, calls } = setup([user("i1", "цены", ["/w/a.pdf"])]);
    await store.resend("i1", "цены в тенге", false);
    expect(calls).toEqual([
      ["thread/rewind", { threadId: "t1", itemId: "i1", files: false }],
      ["turn/start", { threadId: "t1", text: "цены в тенге", mode: "queue", attachments: ["/w/a.pdf"] }],
    ]);
    await store.resend("i1", "ещё раз", true);
    expect(calls[2]).toEqual(["thread/rewind", { threadId: "t1", itemId: "i1", files: true }]);
  });

  it("не отправилось — новый текст и вложения возвращаются в поле ввода", async () => {
    const { store } = setup([user("i1", "цены", ["/w/a.pdf"])], "turn/start");
    await expect(store.resend("i1", "цены в тенге", false)).rejects.toThrow("не вышло");
    expect(store.takeDraft()).toEqual({ text: "цены в тенге", files: ["/w/a.pdf"] });
  });

  it("откат не прошёл — ничего не отправлено, поле ввода не тронуто", async () => {
    const { store, calls } = setup([user("i1", "цены")], "thread/rewind");
    await expect(store.resend("i1", "другое", false)).rejects.toThrow("не вышло");
    expect(calls.map(([m]) => m)).toEqual(["thread/rewind"]);
    expect(store.takeDraft()).toBeNull();
  });

  it("про файлы спрашиваем, только если агент мог менять их после сообщения", () => {
    const v = viewOf([
      user("i1", "раз"),
      snapshot("s1", "i1", "turn"),
      snapshot("s2", "i1", "tool"),
      user("i2", "два"),
      snapshot("s3", "i2", "turn"),
    ]);
    expect(filesTouchedAfter(v, "i1")).toBe(true);
    expect(filesTouchedAfter(v, "i2")).toBe(false);
    expect(filesTouchedAfter(v, "нет такого")).toBe(false);
  });
});
