import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcClient, type ThreadInfo } from "@harness/protocol";
import { afterAll, expect, it } from "vitest";
import { call, FakeModel, makeTools, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { approvalPolicy, openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";

const dir = mkdtempSync(join(tmpdir(), "harness-info-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

it("thread/info: клиент без подписки видит, что тред работает, ждёт ответа и закончил", async () => {
  const approvals = new ApprovalBroker();
  const policy = approvalPolicy("ask-bash");
  const base = makeTools({
    bash: {
      parameters: { type: "object", properties: { command: { type: "string" } } },
      run: async () => ({ content: "ok" }),
    },
  });
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: ":memory:",
    model: "fake",
    client: new FakeModel([{ toolCalls: [call("bash", { command: "ls" })] }, { text: "готово" }]),
    toolHost: { ...base, approval: (c) => policy(c) },
    requestApproval: approvals.request,
    contextWindow: 10_000,
  });
  h.runner.start();
  const server = new RpcServer(h, approvals);
  const connect = () => {
    const pair = memoryPair();
    server.connect(pair.server);
    return new RpcClient(pair.client, { timeoutMs: 5000 });
  };
  const list = connect();
  const seen: ThreadInfo[] = [];
  list.onNotification("thread/info", (n) => seen.push(n.info));

  const owner = connect();
  let allow = (_: { decision: "accept" }) => {};
  owner.onServerRequest("approval/request", () => new Promise<{ decision: "accept" }>((r) => (allow = r)));
  const { thread } = await owner.request("thread/start", { cwd: dir });
  expect((await list.request("thread/list", {})).info?.[thread.id]).toEqual({ status: "idle" });

  await owner.request("turn/start", { threadId: thread.id, text: "Собери отчёт\nпо точкам" });
  await waitUntil(() => seen.at(-1)?.status === "waiting");
  const waiting = (await list.request("thread/list", {})).info?.[thread.id];
  expect(waiting).toMatchObject({ status: "waiting", preview: "Собери отчёт" });
  expect(waiting?.since).toBeTruthy();
  expect(waiting?.context?.window).toBe(10_000);
  expect(waiting?.context?.used).toBeGreaterThan(0);

  allow({ decision: "accept" });
  await waitUntil(() => seen.at(-1)?.status === "idle");
  expect(seen.map((i) => i.status).filter((s, i, a) => s !== a[i - 1])).toEqual([
    "queued",
    "running",
    "waiting",
    "running",
    "idle",
  ]);
  server.close();
  await h.close();
});
