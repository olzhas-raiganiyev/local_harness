import { type BrowserEvent, RpcClient } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { FakeModel, makeTools } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { BrowserBroker, browserOnlyServer } from "./server/browser-broker.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";

const never = () => new Promise<never>(() => {});

/** Одинаково для демона и для отдельного канала evals. */
describe.each(["демон", "только браузер"])("посредник браузера: %s", (kind) => {
  async function setup() {
    const broker = new BrowserBroker();
    const events: BrowserEvent[] = [];
    broker.onEvent((e) => events.push(e));
    let server: { connect(t: ReturnType<typeof memoryPair>["server"]): void };
    if (kind === "демон") {
      const h = await openHarness({
        baseUrl: "http://127.0.0.1:9/v1",
        dbPath: ":memory:",
        model: "fake",
        client: new FakeModel([]),
        toolHost: makeTools({}),
      });
      server = new RpcServer(h, new ApprovalBroker(), new QuestionBroker(), broker);
    } else server = browserOnlyServer(broker);
    const window = () => {
      const pair = memoryPair();
      server.connect(pair.server);
      const client = new RpcClient(pair.client, { timeoutMs: 2_000 });
      const calls: string[] = [];
      client.onServerRequest("browser/open", ({ tab }) => {
        calls.push(`open ${tab}`);
        return {};
      });
      client.onServerRequest("browser/close", ({ tab }) => {
        calls.push(`close ${tab}`);
        return {};
      });
      return { client, calls, drop: pair.drop };
    };
    return { broker, events, window };
  }

  it("команды доходят до окна, ответы и ошибки — обратно", async () => {
    const { broker, events, window } = await setup();
    expect(broker.ready).toBe(false);
    await expect(broker.open("t1")).rejects.toThrow("приложение закрыто");
    const w = window();
    w.client.onServerRequest("browser/send", ({ method, params, session }) => {
      if (method === "Page.navigate") throw new Error("Открываются только адреса http и https");
      return { result: { method, params, session } };
    });
    await w.client.request("browser/attach", {});
    expect(broker.ready).toBe(true);
    await broker.open("t1");
    expect(await broker.send("t1", "Page.enable", { a: 1 }, { session: "S" })).toEqual({
      method: "Page.enable",
      params: { a: 1 },
      session: "S",
    });
    await expect(broker.send("t1", "Page.navigate", { url: "file:///x" })).rejects.toThrow("только адреса");
    await w.client.request("browser/event", { tab: "t1", name: "Host.navigated", params: { status: 200 } });
    await w.client.request("browser/event", { tab: "чужая", name: "Host.navigated", params: {} });
    expect(events).toEqual([{ tab: "t1", name: "Host.navigated", params: { status: 200 } }]);
    await broker.close("t1");
    expect(w.calls).toEqual(["open t1", "close t1"]);
  });

  it("таймаут и прерывание не ждут зависшую страницу; опоздавший ответ пропускается", async () => {
    const { broker, window } = await setup();
    const w = window();
    let answer: (v: { result: unknown }) => void = () => {};
    w.client.onServerRequest("browser/send", () => new Promise((r) => (answer = r)));
    await w.client.request("browser/attach", {});
    await broker.open("t1");
    await expect(broker.send("t1", "Page.enable", {}, { timeoutMs: 30 })).rejects.toThrow("не ответила");
    answer({ result: "поздно" });
    const stop = new AbortController();
    const wait = broker.send("t1", "Page.enable", {}, { signal: stop.signal });
    stop.abort();
    await expect(wait).rejects.toMatchObject({ name: "AbortError" });
    await expect(broker.send("t1", "Page.enable", {}, { signal: stop.signal })).rejects.toMatchObject({
      name: "AbortError",
    });
  });

  it("окно закрылось — ждущие команды и вкладки получают причину", async () => {
    const { broker, events, window } = await setup();
    const w = window();
    w.client.onServerRequest("browser/send", never);
    await w.client.request("browser/attach", {});
    await broker.open("t1");
    const wait = broker.send("t1", "Page.enable");
    w.drop();
    await expect(wait).rejects.toThrow("Браузер недоступен: приложение закрыто");
    expect(events).toEqual([{ tab: "t1", name: "Host.closed", params: { reason: "приложение закрыто" } }]);
    expect(broker.ready).toBe(false);
  });

  it("новое окно заменяет прежнее; прежнее больше не может слать события", async () => {
    const { broker, events, window } = await setup();
    const [a, b] = [window(), window()];
    await a.client.request("browser/attach", {});
    await broker.open("t1");
    await b.client.request("browser/attach", {});
    expect(events.map((e) => e.name)).toEqual(["Host.closed"]);
    await broker.open("t2");
    expect([a.calls, b.calls]).toEqual([["open t1"], ["open t2"]]);
    await a.client.request("browser/event", { tab: "t2", name: "Host.navigated", params: {} });
    expect(events).toHaveLength(1);
    // уход прежнего окна нового не касается
    a.drop();
    await b.client.request("browser/event", { tab: "t2", name: "Host.navigated", params: {} });
    expect(broker.ready).toBe(true);
    expect(events).toHaveLength(2);
  });
});
