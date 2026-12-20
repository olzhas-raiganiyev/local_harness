import { describe, expect, it } from "vitest";
import { RpcClient, RpcClientError, type Transport } from "./client.js";

/** Транспорт в памяти: то, что шлёт клиент, видит тест; тест может прислать ответ. */
function pipe() {
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (t: string) => void = () => {};
  let onClose: (r: string) => void = () => {};
  const transport: Transport = {
    send: (t) => sent.push(JSON.parse(t) as Record<string, unknown>),
    onMessage: (cb) => {
      onMsg = cb;
    },
    onClose: (cb) => {
      onClose = cb;
    },
    close: () => onClose("closed"),
  };
  return { transport, sent, push: (m: unknown) => onMsg(JSON.stringify(m)), drop: (r: string) => onClose(r) };
}

const thread = {
  id: "thr_1",
  title: "t",
  cwd: "/w",
  model: "m",
  createdAt: "2026-12-20T00:00:00.000Z",
  updatedAt: "2026-12-20T00:00:00.000Z",
  archived: false,
};

describe("RpcClient", () => {
  it("запрос → ответ с проверкой схемы; ошибка сервера → RpcClientError", async () => {
    const p = pipe();
    const c = new RpcClient(p.transport);
    const r = c.request("thread/start", { cwd: "/w" });
    expect(p.sent[0]).toMatchObject({ jsonrpc: "2.0", id: 1, method: "thread/start", params: { cwd: "/w" } });
    p.push({ jsonrpc: "2.0", id: 1, result: { thread } });
    expect((await r).thread.id).toBe("thr_1");

    const bad = c.request("thread/list", {});
    p.push({ jsonrpc: "2.0", id: 2, error: { code: -32001, message: "нет треда" } });
    await expect(bad).rejects.toMatchObject({ code: -32001, message: "нет треда" });

    const wrong = c.request("thread/list", {});
    p.push({ jsonrpc: "2.0", id: 3, result: { threads: "не массив" } });
    await expect(wrong).rejects.toThrow(/Неверный ответ thread\/list/);
  });

  it("уведомления валидируются; мусор отбрасывается", () => {
    const p = pipe();
    const c = new RpcClient(p.transport);
    const got: string[] = [];
    c.onNotification("item/delta", (d) => got.push(d.text));
    p.push({
      jsonrpc: "2.0",
      method: "item/delta",
      params: { threadId: "t", turnId: "u", itemId: "i", kind: "text", text: "при" },
    });
    p.push({ jsonrpc: "2.0", method: "item/delta", params: { broken: true } });
    p.push("не json");
    expect(got).toEqual(["при"]);
  });

  it("отвечает на approval/request сервера", async () => {
    const p = pipe();
    const c = new RpcClient(p.transport);
    c.onServerRequest("approval/request", (req) => ({
      decision: req.action.summary.includes("rm") ? "decline" : "accept",
    }));
    p.push({
      jsonrpc: "2.0",
      id: "srv-1",
      method: "approval/request",
      params: {
        threadId: "t",
        turnId: "u",
        itemId: "i",
        requestId: "apr",
        action: { kind: "command", summary: "bash: rm -rf /" },
      },
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(p.sent.at(-1)).toEqual({ jsonrpc: "2.0", id: "srv-1", result: { decision: "decline" } });
  });

  it("обрыв соединения отклоняет висящие запросы; таймаут", async () => {
    const p = pipe();
    const c = new RpcClient(p.transport, { timeoutMs: 20 });
    const slow = c.request("thread/list", {});
    await expect(slow).rejects.toThrow(/Таймаут/);
    const c2 = new RpcClient(pipe().transport);
    const p2 = pipe();
    const c3 = new RpcClient(p2.transport);
    const hang = c3.request("thread/list", {});
    p2.drop("демон упал");
    await expect(hang).rejects.toBeInstanceOf(RpcClientError);
    await expect(hang).rejects.toThrow(/демон упал/);
    expect(c3.isClosed).toBe(true);
    c2.close();
  });
});
