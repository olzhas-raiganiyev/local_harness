import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type DurableEvent, type ModelState, RpcClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { type Harness, type HarnessOptions, openHarness } from "./harness.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";

const Q3 = "qwen/qwen3.8-27b";
const Q4 = "qwen/qwen4-35b-a3b";

/** LM Studio в миниатюре: на запрос к незагруженной модели молча загружает её рядом (BUG-048). */
class FakeStudio {
  readonly server: Server;
  loaded: string[] = [];
  /** Модели, которых касались запросы к чату. */
  asked: { model: string; effort?: string; system: string }[] = [];
  /** Загрузки и выгрузки по порядку. */
  log: string[] = [];
  failLoad = false;
  /** Вызвать во время ответа модели. */
  during: (() => void) | undefined;
  base = "";

  constructor() {
    this.server = createServer((req, res) => {
      let raw = "";
      req.on("data", (d) => (raw += d));
      req.on("end", () => {
        const json = (code: number, body: unknown) => {
          res.writeHead(code, { "Content-Type": "application/json" });
          res.end(JSON.stringify(body));
        };
        if (req.url === "/api/v1/models") return json(200, { models: this.models() });
        const body = JSON.parse(raw || "{}");
        if (req.url === "/api/v1/models/unload") {
          this.log.push(`выгрузить ${body.instance_id}`);
          this.loaded = this.loaded.filter((k) => k !== body.instance_id);
          return json(200, { instance_id: body.instance_id });
        }
        if (req.url === "/api/v1/models/load") {
          this.log.push(`загрузить ${body.model} ${body.context_length}`);
          if (this.failLoad) return json(500, { error: { message: "не хватает памяти" } });
          this.loaded.push(body.model);
          return json(200, { status: "loaded" });
        }
        if (!this.loaded.includes(body.model)) {
          this.log.push(`сам загрузил ${body.model}`);
          this.loaded.push(body.model);
        }
        this.asked.push({
          model: body.model,
          effort: body.reasoning_effort,
          system: String(body.messages[0].content),
        });
        this.during?.();
        res.writeHead(200, { "Content-Type": "text/event-stream" });
        res.end(`data: ${JSON.stringify({ choices: [{ delta: { content: "ок" } }] })}\n\ndata: [DONE]\n\n`);
      });
    });
  }

  private models() {
    const model = (key: string, context_length: number, size_bytes: number, allowed_options: string[]) => ({
      type: "llm",
      key,
      size_bytes,
      max_context_length: 262_144,
      loaded_instances: this.loaded.includes(key) ? [{ id: key, config: { context_length } }] : [],
      capabilities: { vision: true, trained_for_tool_use: true, reasoning: { allowed_options } },
    });
    return [
      model(Q4, 65_536, 32e9, ["off", "low", "high", "xhigh", "on"]),
      model(Q3, 40_000, 23e9, ["off", "low", "medium", "xhigh", "on"]),
      { type: "llm", key: "картинки", loaded_instances: [], capabilities: {} },
    ];
  }

  async start() {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.base = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }
}

let studio: FakeStudio;
let cwd: string;
const open: Harness[] = [];
beforeEach(async () => {
  cwd = mkdtempSync(join(tmpdir(), "models-"));
  studio = new FakeStudio();
  await studio.start();
});
afterEach(async () => {
  for (const h of open.splice(0)) await h.close();
  studio.server.closeAllConnections();
  studio.server.close();
  rmSync(cwd, { recursive: true, force: true });
});

async function start(opts: Partial<HarnessOptions> = {}) {
  const h = await openHarness({
    baseUrl: studio.base,
    dbPath: ":memory:",
    permissionHome: null,
    instructions: false,
    waitForModel: true,
    ...opts,
  });
  open.push(h);
  h.runner.start();
  const ask = async (threadId: string) => {
    h.runner.submit(threadId, { text: "привет" });
    await h.runner.idle();
    return h.store
      .eventsAfter(threadId, 0)
      .filter((e): e is Extract<DurableEvent, { type: "turn/completed" }> => e.type === "turn/completed")
      .at(-1);
  };
  return { h, ask };
}

describe("приложение не загружает модели само (BUG-048)", () => {
  it("чат начат на Qwen3.8, загружена Qwen4 → отвечает Qwen4, лишней загрузки нет", async () => {
    studio.loaded = [Q3];
    const { h, ask } = await start();
    const t = h.store.createThread({ cwd, model: h.model });
    expect(t.model).toBe(Q3);
    await ask(t.id);
    // человек сменил модель в самом LM Studio, ядро при этом не перезапускали
    studio.loaded = [Q4];
    expect((await ask(t.id))?.status).toBe("completed");
    expect(studio.asked.map((a) => a.model)).toEqual([Q3, Q4]);
    expect(studio.asked[1]?.system).toContain("Qwen4 35B A3B");
    expect(studio.log).toEqual([]);
    expect(h.store.getThread(t.id)?.model).toBe(Q4);
    expect(h.store.eventsAfter(t.id, 0)).toContainEqual(
      expect.objectContaining({ type: "thread/modelChanged", model: Q4 }),
    );
    expect(h.contextWindow).toBe(65_536);
  });

  it("не загружено ничего → понятная ошибка, сообщение остаётся в чате, модель не поднимается", async () => {
    const { h, ask } = await start();
    const t = h.store.createThread({ cwd, model: Q3 });
    const end = await ask(t.id);
    expect(end).toMatchObject({ status: "failed" });
    expect(end?.error).toMatch(/^В LM Studio не загружена ни одна модель/);
    expect(h.store.history(t.id).map((e) => e.item.type)).toContain("userMessage");
    expect(studio.asked).toEqual([]);
    expect(studio.log).toEqual([]);
    studio.loaded = [Q4];
    expect((await ask(t.id))?.status).toBe("completed");
  });

  it("модель выгрузили между шагами хода → запроса к ней не будет", async () => {
    studio.loaded = [Q4];
    const { h } = await start();
    studio.loaded = [];
    await expect(
      h.models?.guard(Q4).then(
        () => "запрос ушёл",
        (e: Error) => Promise.reject(e),
      ),
    ).rejects.toThrow(/выгрузили из LM Studio/);
    expect(studio.log).toEqual([]);
  });

  it("загружены обе → чат остаётся на своей", async () => {
    studio.loaded = [Q4, Q3];
    const { h, ask } = await start();
    const t = h.store.createThread({ cwd, model: Q3 });
    await ask(t.id);
    expect(studio.asked[0]?.model).toBe(Q3);
  });

  it("--model с незагруженной моделью → отказ сразу", async () => {
    studio.loaded = [Q4];
    await expect(start({ model: Q3, waitForModel: false })).rejects.toThrow(
      `Модель ${Q3} не загружена в LM Studio (загружена ${Q4})`,
    );
    expect(studio.log).toEqual([]);
  });

  it("режима «средние» у Qwen4 нет → берётся следующий, более сильный", async () => {
    studio.loaded = [Q4];
    const { h, ask } = await start();
    const t = h.store.createThread({ cwd, model: Q3, effort: "medium" });
    await ask(t.id);
    expect(studio.asked[0]?.effort).toBe("high");
  });
});

describe("выбор модели человеком (D-090)", () => {
  async function connect(h: Harness) {
    const server = new RpcServer(h, new ApprovalBroker(), new QuestionBroker());
    const pair = memoryPair();
    server.connect(pair.server);
    const client = new RpcClient(pair.client, { timeoutMs: 5_000 });
    const states: ModelState[] = [];
    client.onNotification("model/changed", (s) => void states.push(s));
    const settled = async () => {
      await expect.poll(() => states.at(-1)?.loading === undefined && states.length > 0).toBe(true);
      return states.at(-1);
    };
    return { client, states, settled };
  }

  it("список: что скачано и загружено; моделей без инструментов в нём нет", async () => {
    studio.loaded = [Q4];
    const { h } = await start();
    const { client } = await connect(h);
    expect(await client.request("model/list", {})).toEqual({
      current: { key: Q4, efforts: ["none", "low", "high", "xhigh"], effort: "none" },
      models: [
        { key: Q4, loaded: true, window: 65_536, sizeBytes: 32e9 },
        { key: Q3, loaded: false, window: null, sizeBytes: 23e9 },
      ],
    });
  });

  it("незагруженная: сначала выгружается прежняя, потом загружается новая, чат продолжает она", async () => {
    studio.loaded = [Q4];
    const { h, ask } = await start();
    const { client, states, settled } = await connect(h);
    const t = h.store.createThread({ cwd, model: Q4 });
    await client.request("model/use", { key: Q3 });
    // сообщение, отправленное во время загрузки, дожидается её
    expect((await ask(t.id))?.status).toBe("completed");
    expect((await settled())?.current?.key).toBe(Q3);
    expect(states[0]).toMatchObject({ loading: Q3, current: null });
    expect(studio.log).toEqual([`выгрузить ${Q4}`, `загрузить ${Q3} 65536`]);
    expect(studio.asked.map((a) => a.model)).toEqual([Q3]);
  });

  it("загружены обе → переключение без загрузок, и чат идёт на выбранной", async () => {
    studio.loaded = [Q4, Q3];
    const { h, ask } = await start();
    const { client, settled } = await connect(h);
    const t = h.store.createThread({ cwd, model: Q4 });
    await client.request("model/use", { key: Q3 });
    expect((await settled())?.current?.key).toBe(Q3);
    await ask(t.id);
    expect(studio.asked[0]?.model).toBe(Q3);
    expect(studio.log).toEqual([]);
  });

  it("загрузка не удалась → причина видна, ход без модели не начинается", async () => {
    studio.loaded = [Q4];
    studio.failLoad = true;
    const { h, ask } = await start();
    const { client, settled } = await connect(h);
    await client.request("model/use", { key: Q3 });
    const end = await settled();
    expect(end?.current).toBeNull();
    expect(end?.problem).toMatch(/Не удалось переключиться на Qwen3\.8 27B\..*не хватает памяти/);
    const t = h.store.createThread({ cwd, model: Q4 });
    expect((await ask(t.id))?.status).toBe("failed");
    expect(studio.asked).toEqual([]);
  });

  it("агент работает → сменить модель нельзя", async () => {
    studio.loaded = [Q4];
    const { h, ask } = await start();
    const { client } = await connect(h);
    const t = h.store.createThread({ cwd, model: Q4 });
    let refused: Promise<unknown> | undefined;
    studio.during = () => {
      refused = client.request("model/use", { key: Q3 }).catch((e: Error) => e.message);
    };
    await ask(t.id);
    expect(await refused).toMatch(/Агент сейчас работает/);
    expect(studio.log).toEqual([]);
  });
});
