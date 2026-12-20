import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DurableEvent, ErrorCode, type ItemDelta, RpcClient } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { call, deferred, echoTool, FakeModel, makeTools, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { approvalPolicy, openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";

const dir = mkdtempSync(join(tmpdir(), "harness-rpc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function setup(script: Reply[] | ((req: never, i: number) => Reply), extraTools = {}) {
  const approvals = new ApprovalBroker();
  const policy = approvalPolicy("ask-bash");
  const base = makeTools({ echo: echoTool, ...extraTools });
  const tools = { ...base, approval: (c: Parameters<typeof policy>[0]) => policy(c) };
  const model = new FakeModel(script as never);
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: ":memory:",
    model: "fake",
    client: model,
    toolHost: tools,
    requestApproval: approvals.request,
  });
  h.runner.start();
  const server = new RpcServer(h, approvals);
  const connect = () => {
    const pair = memoryPair();
    server.connect(pair.server);
    const client = new RpcClient(pair.client, { timeoutMs: 5000 });
    const events: DurableEvent[] = [];
    const deltas: ItemDelta[] = [];
    client.onNotification("thread/event", (e) => events.push(e));
    client.onNotification("item/delta", (d) => deltas.push(d));
    return { client, events, deltas, drop: pair.drop };
  };
  return { h, server, model, tools: base, connect };
}

describe("RpcServer", () => {
  it("thread/start → turn/start: ответ сразу, затем события по порядку и дельты", async () => {
    const s = await setup([{ text: "Привет!" }]);
    const c = s.connect();
    const { thread } = await c.client.request("thread/start", { cwd: dir });
    const { turnId } = await c.client.request("turn/start", { threadId: thread.id, text: "hi" });
    await waitUntil(() => c.events.some((e) => e.type === "turn/completed"));
    const seqs = c.events.map((e) => e.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(c.events.find((e) => e.type === "turn/completed")).toMatchObject({ turnId, status: "completed" });
    expect(c.deltas.map((d) => d.text).join("")).toBe("Привет!");
    const { threads } = await c.client.request("thread/list", {});
    expect(threads.map((t) => t.id)).toContain(thread.id);
  });

  it("thread/events: replay после seq + syncSeq, затем живые события без дыр", async () => {
    const gate = deferred();
    const s = await setup([{ text: "первый" }, { text: "второй", waitFor: gate.promise }]);
    const a = s.connect();
    const { thread } = await a.client.request("thread/start", { cwd: dir });
    await a.client.request("turn/start", { threadId: thread.id, text: "1" });
    await waitUntil(() => a.events.some((e) => e.type === "turn/completed"));
    await a.client.request("turn/start", { threadId: thread.id, text: "2" });
    await waitUntil(() => a.events.filter((e) => e.type === "turn/started").length === 2);

    // второй клиент (переподключение UI) догоняет по replay
    const b = s.connect();
    const r = await b.client.request("thread/events", { threadId: thread.id, after: 3 });
    expect(r.events[0]?.seq).toBe(4);
    expect(r.syncSeq).toBe(r.events.at(-1)?.seq);
    gate.resolve();
    await waitUntil(() => b.events.some((e) => e.type === "turn/completed"));
    const all = [...r.events.map((e) => e.seq), ...b.events.map((e) => e.seq)];
    expect(all).toEqual(Array.from({ length: all.length }, (_, i) => i + 4));
  });

  it("ошибки: неверные параметры, нет треда, нет метода, fork", async () => {
    const s = await setup([{ text: "x" }]);
    const { client } = s.connect();
    await expect(client.request("thread/start", { cwd: "relative" } as never)).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
    });
    await expect(client.request("thread/start", { cwd: join(dir, "nope") })).rejects.toMatchObject({
      code: ErrorCode.InvalidParams,
    });
    await expect(client.request("thread/resume", { threadId: "thr_x" })).rejects.toMatchObject({
      code: ErrorCode.ThreadNotFound,
    });
    await expect(client.request("thread/fork", { threadId: "thr_x" })).rejects.toMatchObject({
      code: ErrorCode.MethodNotFound,
    });
    await expect(client.request("bogus" as never, {} as never)).rejects.toMatchObject({
      code: ErrorCode.MethodNotFound,
    });
  });

  it("одобрение: запрос приходит клиенту; переподключившийся клиент получает висящий запрос", async () => {
    const s = await setup([{ toolCalls: [call("bash", { command: "ls -la" })] }, { text: "готово" }], {
      bash: {
        parameters: { type: "object", properties: { command: { type: "string" } } },
        run: async () => ({ content: "ok" }),
      },
    });
    const a = s.connect();
    const asked: string[] = [];
    a.client.onServerRequest("approval/request", (req) => {
      asked.push(req.action.summary);
      return new Promise(() => {}); // UI «закрыли» до ответа
    });
    const { thread } = await a.client.request("thread/start", { cwd: dir });
    await a.client.request("turn/start", { threadId: thread.id, text: "покажи файлы" });
    await waitUntil(() => asked.length === 1);
    expect(asked[0]).toBe("bash: ls -la");
    a.drop();

    const b = s.connect();
    b.client.onServerRequest("approval/request", () => ({ decision: "acceptForSession" }));
    await b.client.request("thread/resume", { threadId: thread.id });
    await waitUntil(() => s.h.store.listTurns(thread.id)[0]?.status === "completed");
    expect(s.tools.calls).toHaveLength(1);
    const resolved = s.h.store.eventsAfter(thread.id, 0).find((e) => e.type === "approval/resolved");
    expect(resolved).toMatchObject({ decision: "acceptForSession" });
  });

  it("turn/interrupt останавливает ход", async () => {
    const s = await setup([{ text: "долго", hang: true }]);
    const c = s.connect();
    const { thread } = await c.client.request("thread/start", { cwd: dir });
    const { turnId } = await c.client.request("turn/start", { threadId: thread.id, text: "x" });
    await waitUntil(() => c.deltas.length > 0);
    await c.client.request("turn/interrupt", { threadId: thread.id });
    await waitUntil(() => c.events.some((e) => e.type === "turn/completed"));
    expect(c.events.find((e) => e.type === "turn/completed")).toMatchObject({
      turnId,
      status: "interrupted",
    });
  });
});
