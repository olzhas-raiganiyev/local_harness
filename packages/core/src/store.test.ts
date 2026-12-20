import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { DurableEvent, type Item } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { newId } from "./ids.js";
import { SCHEMA_VERSION } from "./store/migrations.js";
import { RECOVERY_PENDING, RECOVERY_RUNNING, RECOVERY_TURN_ERROR, SessionStore } from "./store/store.js";

const dirs: string[] = [];
function tempDb(): string {
  const d = mkdtempSync(join(tmpdir(), "harness-store-"));
  dirs.push(d);
  return join(d, "nested", "state.db");
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const mem = () => new SessionStore({ path: ":memory:" });

function seqsOf(store: SessionStore, threadId: string): number[] {
  return store.eventsAfter(threadId, 0).map((e) => e.seq);
}

describe("SessionStore: схема и треды", () => {
  it("создаёт каталог, мигрирует один раз, повторное открытие не ломает", () => {
    const path = tempDb();
    const a = new SessionStore({ path });
    const t = a.createThread({ cwd: "/tmp/w", model: "m" });
    a.close();
    const b = new SessionStore({ path });
    expect(b.getThread(t.id)?.cwd).toBe("/tmp/w");
    b.close();
    const raw = new DatabaseSync(path);
    expect((raw.prepare("PRAGMA user_version").get() as { user_version: number }).user_version).toBe(
      SCHEMA_VERSION,
    );
    expect((raw.prepare("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode).toBe("wal");
    raw.close();
  });

  it("отказывается открывать базу новее кода", () => {
    const path = tempDb();
    new SessionStore({ path }).close();
    const raw = new DatabaseSync(path);
    raw.exec(`PRAGMA user_version = ${SCHEMA_VERSION + 1}`);
    raw.close();
    expect(() => new SessionStore({ path })).toThrow(/новее кода/);
  });

  it("треды: создание, список, архив", () => {
    const s = mem();
    const a = s.createThread({ cwd: "/a", model: "m", title: "A" });
    s.createThread({ cwd: "/b", model: "m" });
    s.archiveThread(a.id);
    expect(s.listThreads().map((t) => t.cwd)).toEqual(["/b"]);
    expect(s.listThreads(true)).toHaveLength(2);
    expect(s.getThread(a.id)?.archived).toBe(true);
    expect(() => s.enqueue(a.id, { text: "x", mode: "queue" })).toThrow(/архиве/);
    expect(s.eventsAfter(a.id, 0).map((e) => e.type)).toEqual(["thread/started", "thread/archived"]);
  });
});

describe("SessionStore: журнал", () => {
  it("seq монотонный и без дыр, каждое событие валидно по протоколу", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const { turnId } = s.enqueue(t.id, { text: "привет", mode: "queue" });
    s.startTurn(turnId);
    s.consumeInbox(turnId, 1);
    s.finishTurn(turnId, "completed");
    const events = s.eventsAfter(t.id, 0);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    for (const e of events) expect(() => DurableEvent.parse(e)).not.toThrow();
    expect(s.lastSeq(t.id)).toBe(events.length);
    expect(s.eventsAfter(t.id, 3).map((e) => e.seq)[0]).toBe(4);
  });

  it("подписчики получают события только после COMMIT; откат не оставляет следов", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const got: number[] = [];
    s.subscribe((e) => got.push(e.seq));
    const before = s.lastSeq(t.id);
    const ghost: Item = {
      id: newId("itm"),
      threadId: t.id,
      turnId: "turn_x",
      createdAt: new Date().toISOString(),
      type: "agentMessage",
      text: "",
    };
    expect(() => s.completeItem(ghost)).toThrow(/не был начат/);
    expect(s.lastSeq(t.id)).toBe(before);
    expect(got).toEqual([]);
    s.enqueue(t.id, { text: "x", mode: "queue" });
    expect(got).toEqual([before + 1]);
  });
});

describe("SessionStore: inbox и ходы", () => {
  it("queue создаёт ход в очереди, consumeInbox превращает сообщение в userMessage один раз", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const r = s.enqueue(t.id, { text: "сделай", mode: "queue", attachments: ["/w/a.txt"] });
    expect(r.joined).toBe(false);
    expect(s.nextQueuedTurn(t.id)?.id).toBe(r.turnId);
    s.startTurn(r.turnId);
    const items = s.consumeInbox(r.turnId, 1);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ type: "userMessage", text: "сделай", attachments: ["/w/a.txt"] });
    expect(s.consumeInbox(r.turnId, 2)).toHaveLength(0);
  });

  it("steer при идущем ходе вливается в него; без идущего — новый ход", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const idle = s.enqueue(t.id, { text: "a", mode: "steer" });
    expect(idle.joined).toBe(false);
    s.startTurn(idle.turnId);
    s.consumeInbox(idle.turnId, 1);
    const joined = s.enqueue(t.id, { text: "b", mode: "steer" });
    expect(joined).toEqual({ turnId: idle.turnId, joined: true });
    // completed не закрывает ход, пока в inbox есть steer
    expect(s.finishTurn(idle.turnId, "completed")).toBe(false);
    expect(s.consumeInbox(idle.turnId, 2).map((i) => (i.type === "userMessage" ? i.text : ""))).toEqual([
      "b",
    ]);
    expect(s.finishTurn(idle.turnId, "completed")).toBe(true);
    expect(s.getTurn(idle.turnId)?.status).toBe("completed");
  });

  it("непрочитанный steer при прерывании переезжает в новый ход", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const { turnId } = s.enqueue(t.id, { text: "a", mode: "queue" });
    s.startTurn(turnId);
    s.consumeInbox(turnId, 1);
    s.enqueue(t.id, { text: "поправка", mode: "steer" });
    s.finishTurn(turnId, "interrupted");
    const next = s.nextQueuedTurn(t.id);
    expect(next && next.id !== turnId).toBe(true);
    if (!next) return;
    s.startTurn(next.id);
    expect(s.consumeInbox(next.id, 1)[0]).toMatchObject({ text: "поправка" });
  });

  it("ход из очереди можно отменить", () => {
    const s = mem();
    const t = s.createThread({ cwd: "/w", model: "m" });
    const { turnId } = s.enqueue(t.id, { text: "a", mode: "queue" });
    expect(s.cancelQueuedTurn(turnId)).toBe(true);
    expect(s.getTurn(turnId)?.status).toBe("interrupted");
    expect(s.nextQueuedTurn(t.id)).toBeUndefined();
    expect(s.cancelQueuedTurn(turnId)).toBe(false);
  });
});

describe("SessionStore: восстановление после падения", () => {
  it("running-ход → failed, вызовы → failed без повтора, остальное закрывается", () => {
    const path = tempDb();
    const s = new SessionStore({ path });
    const t = s.createThread({ cwd: "/w", model: "m" });
    const { turnId } = s.enqueue(t.id, { text: "a", mode: "queue" });
    s.startTurn(turnId);
    s.consumeInbox(turnId, 1);
    const base = { threadId: t.id, turnId, createdAt: new Date().toISOString() };
    const msg: Item = { ...base, id: newId("itm"), type: "agentMessage", text: "частичный" };
    const running: Item = {
      ...base,
      id: newId("itm"),
      type: "toolCall",
      callId: "c1",
      tool: "bash",
      arguments: "{}",
      status: "pending",
    };
    const pending: Item = { ...running, id: newId("itm"), callId: "c2" };
    const approval: Item = {
      ...base,
      id: newId("itm"),
      type: "approvalRequest",
      requestId: "apr1",
      action: { kind: "command", summary: "bash: ls" },
    };
    s.startItem(msg, 1);
    s.startItems([running, pending], 1);
    s.updateItem({ ...running, status: "running" });
    s.startItem(approval, 1);
    s.enqueue(t.id, { text: "steer до падения", mode: "steer" });
    s.close(); // «падение»: процесс исчез, база осталась

    const r = new SessionStore({ path });
    expect(r.recover()).toEqual({ turns: 1, toolCalls: 2 });
    const byId = new Map(r.history(t.id).map((h) => [h.item.id, h]));
    expect(byId.get(running.id)?.item).toMatchObject({ status: "failed", content: RECOVERY_RUNNING });
    expect(byId.get(pending.id)?.item).toMatchObject({ status: "failed", content: RECOVERY_PENDING });
    expect(byId.get(msg.id)).toMatchObject({ done: true, item: { text: "частичный" } });
    expect(byId.get(approval.id)?.item).toMatchObject({ decision: "cancel" });
    expect(r.getTurn(turnId)).toMatchObject({ status: "failed", error: RECOVERY_TURN_ERROR });
    expect(r.nextQueuedTurn(t.id)).toBeDefined();
    const seqs = seqsOf(r, t.id);
    expect(seqs).toEqual(seqs.map((_, i) => i + 1));
    // повторный recover ничего не делает
    expect(r.recover()).toEqual({ turns: 0, toolCalls: 0 });
    r.close();
  });
});
