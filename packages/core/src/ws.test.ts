import { connectWebSocket, RpcClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { FakeModel, makeTools } from "./__tests__/fakes.js";
import { openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";
import { allowedOrigin, listenWebSocket, type WsListener } from "./server/ws.js";

let listener: WsListener;
let close: () => Promise<void>;
beforeAll(async () => {
  const approvals = new ApprovalBroker();
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: ":memory:",
    model: "fake",
    client: new FakeModel([{ text: "ok" }]),
    toolHost: makeTools({}),
  });
  const server = new RpcServer(h, approvals);
  listener = await listenWebSocket(server, { ticket: "secret-ticket" });
  close = async () => {
    await listener.close();
    await h.close();
  };
});
afterAll(() => close());

const handshake = (url: string, headers: Record<string, string> = {}) =>
  new Promise<number>((resolve) => {
    const ws = new WebSocket(url, { headers });
    ws.on("open", () => {
      ws.close();
      resolve(101);
    });
    ws.on("unexpected-response", (_req, res) => resolve(res.statusCode ?? 0));
    ws.on("error", () => resolve(-1));
  });

describe("WebSocket-транспорт демона", () => {
  it("слушает только 127.0.0.1", () => {
    expect(listener.url).toMatch(/^ws:\/\/127\.0\.0\.1:\d+\/$/);
  });

  it("без тикета или с чужим — 401; чужой сайт — 403; локальный UI — ок", async () => {
    expect(await handshake(listener.url)).toBe(401);
    expect(await handshake(`${listener.url}?ticket=wrong`)).toBe(401);
    expect(await handshake(`${listener.url}?ticket=secret-ticket`, { Origin: "https://evil.example" })).toBe(
      403,
    );
    expect(await handshake(`${listener.url}?ticket=secret-ticket`, { Origin: "http://localhost:5173" })).toBe(
      101,
    );
    expect(await handshake(`${listener.url}?ticket=secret-ticket`, { Origin: "file://" })).toBe(101);
  });

  it("встроенный WebSocket Node + RpcClient работают через тикет", async () => {
    const t = await connectWebSocket(`${listener.url}?ticket=secret-ticket`);
    const client = new RpcClient(t);
    const { threads } = await client.request("thread/list", {});
    expect(threads).toEqual([]);
    client.close();
  });

  it("allowedOrigin", () => {
    expect(allowedOrigin(undefined)).toBe(true);
    expect(allowedOrigin("null")).toBe(true);
    expect(allowedOrigin("app://harness")).toBe(true);
    expect(allowedOrigin("http://127.0.0.1:4173")).toBe(true);
    expect(allowedOrigin("http://localhost.evil.com")).toBe(false);
    expect(allowedOrigin("garbage")).toBe(false);
  });
});
