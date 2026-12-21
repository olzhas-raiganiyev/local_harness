import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DurableEvent, ErrorCode, RpcClient } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterAll, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "harness-rwrpc-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("RPC: thread/rewind и thread/fork (P2-05)", () => {
  it("rewind возвращает файлы и текст; fork создаёт ветку; ошибки — понятные", async () => {
    const ws = join(root, "ws");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(ws);
    let script: Reply[] = [];
    const h = await openHarness({
      baseUrl: "http://127.0.0.1:9/v1",
      dbPath: join(root, "state.db"),
      model: "fake",
      client: new FakeModel((_r, i) => script[i] as Reply),
      toolHost: createToolHost({ sandbox: noSandbox, fileWorker: false }),
      instructions: false,
    });
    h.runner.start();
    const server = new RpcServer(h, new ApprovalBroker());
    const pair = memoryPair();
    server.connect(pair.server);
    const client = new RpcClient(pair.client, { timeoutMs: 5000 });
    const events: DurableEvent[] = [];
    client.onNotification("thread/event", (e) => events.push(e));

    script = [
      { toolCalls: [call("write_file", { path: join(ws, "a.txt"), content: "1" })] },
      { text: "ок" },
      { toolCalls: [call("write_file", { path: join(ws, "a.txt"), content: "2" })] },
      { text: "ок" },
    ];
    const { thread } = await client.request("thread/start", { cwd: ws });
    await client.request("turn/start", { threadId: thread.id, text: "раз" });
    await waitUntil(() => events.filter((e) => e.type === "turn/completed").length === 1);
    await client.request("turn/start", { threadId: thread.id, text: "два" });
    await waitUntil(() => events.filter((e) => e.type === "turn/completed").length === 2);
    expect(readFileSync(join(ws, "a.txt"), "utf8")).toBe("2");
    // снимки — рядом с базой, не в ~/.harness
    expect(existsSync(join(root, "snapshots"))).toBe(true);

    const second = h.store
      .history(thread.id)
      .map((x) => x.item)
      .filter((x) => x.type === "userMessage")[1];
    const r = await client.request("thread/rewind", { threadId: thread.id, itemId: second?.id as string });
    expect(r).toMatchObject({ filesRestored: true, text: "два" });
    expect(readFileSync(join(ws, "a.txt"), "utf8")).toBe("1");
    await waitUntil(() => events.some((e) => e.type === "thread/rewound"));

    const { thread: branch } = await client.request("thread/fork", { threadId: thread.id });
    expect(branch.forkedFrom).toEqual({ threadId: thread.id });
    const { threads } = await client.request("thread/list", {});
    expect(threads.map((t) => t.id)).toEqual(expect.arrayContaining([thread.id, branch.id]));

    await expect(
      client.request("thread/rewind", { threadId: thread.id, itemId: "itm_nope" }),
    ).rejects.toMatchObject({
      code: ErrorCode.InvalidRequest,
    });
    await expect(client.request("thread/fork", { threadId: "thr_nope" })).rejects.toMatchObject({
      code: ErrorCode.ThreadNotFound,
    });
    await h.close();
  });
});
