import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ChatResult, ContentPart } from "@harness/model";
import { describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools, type Reply } from "./__tests__/fakes.js";
import { openHarness } from "./harness.js";
import { IMAGE_PRUNED_NOTE } from "./history.js";
import { estimatePromptTokens, promptImageTokens, Runner, type StepInfo, withImageTokens } from "./runner.js";
import { SessionStore } from "./store/store.js";

const image = { file: "/tmp/x.jpg", width: 1088, height: 1536, tokens: 1634 };
const tools = () =>
  makeTools({
    look: { run: async () => ({ content: "[Картинка x.png]", images: [image] }) },
    echo: echoTool,
  });

/** Модель, чей usage — символы текста / 3, плюс картинки, если сервер их считает. */
class CountingModel extends FakeModel {
  private readonly counts: boolean;
  constructor(script: Reply[], counts: boolean) {
    super(script);
    this.counts = counts;
  }
  override async *stream(req: ChatRequest, opts: { signal?: AbortSignal } = {}) {
    const gen = super.stream(req, opts);
    for (;;) {
      const r = await gen.next();
      const images = promptImageTokens(req.messages);
      const promptTokens = estimatePromptTokens(req) - (this.counts ? 0 : images);
      const usage = { promptTokens, completionTokens: 1 };
      if (r.done) return { ...r.value, usage } as ChatResult;
      yield r.value.type === "done"
        ? { type: "done" as const, result: { ...r.value.result, usage } }
        : r.value;
    }
  }
}

async function play(script: Reply[], opts: { contextWindow?: number; counts?: boolean } = {}) {
  const store = new SessionStore({ path: ":memory:" });
  const model = new CountingModel(script, opts.counts ?? false);
  const steps: StepInfo[] = [];
  const runner = new Runner({
    store,
    model,
    tools: tools(),
    systemPrompt: "SYS",
    onStep: (s) => steps.push(s),
    ...(opts.contextWindow ? { contextWindow: opts.contextWindow, compaction: true } : {}),
  });
  runner.start();
  const thread = store.createThread({ cwd: "/work", model: "fake" });
  const { turnId } = runner.submit(thread.id, { text: "посмотри" });
  await runner.idle();
  return { store, model, steps, turn: store.getTurn(turnId), items: store.history(thread.id) };
}

describe("картинки в истории (P4-03)", () => {
  it("модель видит текст и картинку; в журнале — ссылка на файл; старый префикс не меняется", async () => {
    const { model, turn, items } = await play([
      { toolCalls: [call("look", {}, "c1")] },
      { toolCalls: [call("echo", { text: "a" }, "c2")] },
      { text: "вижу" },
    ]);
    expect(turn?.status).toBe("completed");
    const shown = model.requests[1]?.messages.at(-1);
    expect(shown).toEqual({
      role: "tool",
      toolCallId: "c1",
      content: [
        { type: "text", text: "[Картинка x.png]" },
        { type: "image_file", file: image.file, tokens: image.tokens },
      ] satisfies ContentPart[],
    });
    const saved = items.find((i) => i.item.type === "toolCall")?.item;
    expect(saved).toMatchObject({ images: [image] });
    // кэш префикса: следующий запрос начинается с предыдущего
    const [, second, third] = model.requests;
    expect(third?.messages.slice(0, second?.messages.length)).toEqual(second?.messages);
  });

  it("размер промпта верен, считает сервер картинки или нет", async () => {
    const script = [
      { toolCalls: [call("look")] },
      { toolCalls: [call("echo", { text: "a" })] },
      { text: "ок" },
    ];
    const silent = await play(script);
    const counting = await play(script, { counts: true });
    for (const { steps, model } of [silent, counting])
      expect(steps.map((s) => s.promptTokens)).toEqual(model.requests.map((r) => estimatePromptTokens(r)));
    expect(silent.steps[1]?.promptTokens).toBeGreaterThan(image.tokens);
  });

  it("withImageTokens: не прибавляет дважды", () => {
    expect(withImageTokens(100, 100, 1600)).toBe(1700);
    expect(withImageTokens(1700, 100, 1600)).toBe(1700);
  });

  it("переполнение окна картинками замечено, хотя сервер о них молчит", async () => {
    const { turn } = await play([{ toolCalls: [call("look")] }, { text: "ок" }], { contextWindow: 1500 });
    expect(turn?.error).toMatch(/^context_overflow/);
  });

  it("компакция заменяет старую картинку текстом, свежая остаётся", async () => {
    const { model, items, turn } = await play(
      [
        { toolCalls: [call("look", { n: 1 }, "c1")] },
        { toolCalls: [call("look", { n: 2 }, "c2")] },
        { toolCalls: [call("look", { n: 3 }, "c3")] },
        { text: "ок" },
      ],
      { contextWindow: 7000 },
    );
    expect(turn?.status).toBe("completed");
    const prune = items.find((i) => i.item.type === "compaction")?.item;
    expect(prune).toMatchObject({ type: "compaction", kind: "prune" });
    const last = model.requests.at(-1)?.messages ?? [];
    const results = last.filter((m) => m.role === "tool");
    expect(results[0]?.content).toBe(`[Картинка x.png]\n${IMAGE_PRUNED_NOTE}`);
    expect(results.at(-1)?.content).toBeInstanceOf(Array);
    expect(promptImageTokens(last)).toBeLessThan(image.tokens * 3);
  });
});

describe("видит ли модель картинки", () => {
  const ask = async (models: unknown) => {
    const dir = mkdtempSync(join(tmpdir(), "harness-vision-"));
    writeFileSync(join(dir, "a.png"), "не картинка");
    let n = 0;
    const s = createServer((req, res) => {
      req.resume();
      if (req.method === "GET") {
        if (!models && req.url === "/api/v1/models") {
          res.writeHead(404).end();
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify(models ? { models } : { data: [{ id: "m" }] }));
        return;
      }
      const c = { id: "c", index: 0, function: { name: "read_file", arguments: `{"path":"${dir}/a.png"}` } };
      const delta = n++ ? { content: "ок" } : { tool_calls: [c] };
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\ndata: [DONE]\n\n`);
    });
    await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
    const h = await openHarness({
      baseUrl: `http://127.0.0.1:${(s.address() as AddressInfo).port}/v1`,
      dbPath: ":memory:",
      model: "m",
      permissionHome: null,
      instructions: false,
      documentsEnv: join(dir, "нет"),
    });
    try {
      h.runner.start();
      const t = h.store.createThread({ cwd: dir, model: "m" });
      h.runner.submit(t.id, { text: "посмотри" });
      await h.runner.idle();
      const item = h.store.history(t.id).find((e) => e.item.type === "toolCall")?.item;
      return item?.type === "toolCall" ? item.content : undefined;
    } finally {
      await h.close();
      s.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const model = (vision: boolean) => [
    { type: "llm", key: "m", loaded_instances: [{ id: "m" }], capabilities: { vision } },
  ];

  it("LM Studio сказал «нет» — отказ; «да» или неизвестно — пробуем", async () => {
    expect(await ask(model(false))).toContain("не видит картинок");
    expect(await ask(model(true))).toContain("harness docs install");
    expect(await ask(null)).toContain("harness docs install");
  });
});
