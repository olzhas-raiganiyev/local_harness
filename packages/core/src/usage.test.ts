import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest, ChatResult, ModelClient, StreamEvent, Usage } from "@harness/model";
import type { DurableEvent, TokenUsage } from "@harness/protocol";
import { beforeEach, describe, expect, it } from "vitest";
import { Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";
import { TASK } from "./subagents.js";

type Step = { text?: string; calls?: string[]; usage: Usage | null; hold?: () => Promise<void> };

const isChild = (r: ChatRequest) => String(r.messages[0]?.content).startsWith("Ты — субагент explore");

/** Модель по сценарию: слово = одно событие стрима; usage — как у настоящего сервера, в конце. */
function model(steps: Step[], child: Step[]): ModelClient {
  return {
    async *stream(
      req: ChatRequest,
      o: { signal?: AbortSignal } = {},
    ): AsyncGenerator<StreamEvent, ChatResult> {
      const s = (isChild(req) ? child : steps).shift();
      if (!s) throw new Error("сценарий кончился");
      for (const w of (s.text ?? "").split(" ")) if (w) yield { type: "text", delta: `${w} ` };
      await s.hold?.();
      if (o.signal?.aborted) throw Object.assign(new Error("отмена"), { name: "AbortError" });
      const result: ChatResult = {
        content: s.text ?? "",
        reasoning: "",
        toolCalls: (s.calls ?? []).map((name, i) => ({
          id: `c${i}`,
          name,
          arguments: name === TASK ? '{"description":"поиск","prompt":"найди"}' : "{}",
        })),
        finishReason: "stop",
        usage: s.usage,
        timings: { ttftMs: 1, totalMs: 1 },
      };
      yield { type: "done", result };
      return result;
    },
    chat: () => Promise.reject(new Error("не нужен")),
  } as unknown as ModelClient;
}

const u = (promptTokens: number, completionTokens: number, more: Partial<Usage> = {}): Usage => ({
  promptTokens,
  completionTokens,
  ...more,
});

let store: SessionStore;
let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "usage-"));
  store = new SessionStore({ path: ":memory:" });
});

function setup(steps: Step[], child: Step[] = []) {
  const runner = new Runner({
    store,
    model: model(steps, child),
    systemPrompt: "SYS",
    subagents: true,
    tools: {
      schemas: () => [{ name: "look", description: "", parameters: { type: "object", properties: {} } }],
      run: async () => ({ ok: true, content: "ок" }),
    } as never,
    contextWindow: 65_536,
    compaction: false,
  } as never);
  const thread = store.createThread({ cwd, model: "m", title: "т" });
  const ask = (text = "привет") =>
    new Promise<Extract<DurableEvent, { type: "turn/completed" }>>((resolve) => {
      const { turnId } = runner.submit(thread.id, { text });
      const off = store.subscribe((e) => {
        if (e.type !== "turn/completed" || e.turnId !== turnId) return;
        off();
        resolve(e);
      });
    });
  return { runner, thread, ask };
}

describe("токены запроса (U-01)", () => {
  it("складывает шаги: новое отдельно от повторно отправленного", async () => {
    const { ask } = setup([
      { calls: ["look"], usage: u(1000, 20) },
      { text: "готово", usage: u(1100, 5) },
    ]);
    // второй шаг: 1020 токенов модель уже видела, нового — 80
    expect((await ask()).usage).toEqual({ read: 1080, written: 25, sent: 2100 });
  });

  it("следующий запрос того же треда считает только новое", async () => {
    const { ask } = setup([
      { text: "раз", usage: u(1000, 10) },
      { text: "два", usage: u(1030, 10) },
    ]);
    await ask();
    expect((await ask()).usage).toEqual({ read: 20, written: 10, sent: 1030 });
  });

  it("верит серверу, если он сообщает кэш; после рассуждений кэш короче", async () => {
    const { ask } = setup([
      { text: "раз", usage: u(1000, 50, { reasoningTokens: 40 }) },
      { text: "два", usage: u(1030, 10) },
      { text: "три", usage: u(1100, 10, { cachedTokens: 600 }) },
    ]);
    await ask();
    expect((await ask()).usage?.read).toBe(30);
    expect((await ask()).usage?.read).toBe(500);
  });

  it("сервер токены не сообщает — не показываем ничего", async () => {
    const { ask } = setup([{ text: "раз два", usage: null }]);
    expect(await ask()).not.toHaveProperty("usage");
  });

  it("растёт, пока модель пишет; у прерванного хода остаётся оценка", async () => {
    let release = () => {};
    const held = new Promise<void>((r) => {
      release = r;
    });
    let started = () => {};
    const writing = new Promise<void>((r) => {
      started = r;
    });
    const { runner, thread, ask } = setup([
      {
        text: "раз два три",
        usage: u(1000, 3),
        hold: () => {
          started();
          return held;
        },
      },
    ]);
    const seen: (TokenUsage | undefined)[] = [];
    runner.onContext((id) => seen.push(runner.usageOf(id)));
    const done = ask();
    await writing;
    expect(runner.usageOf(thread.id)?.written).toBe(3);
    expect(seen.length).toBeGreaterThan(0);
    runner.interrupt(thread.id);
    release();
    const e = await done;
    expect(e.status).toBe("interrupted");
    expect(e.usage?.written).toBe(3);
    expect(runner.usageOf(thread.id)).toBeUndefined();
  });

  it("субагент считается в запросе, который его вызвал", async () => {
    let live: TokenUsage | undefined;
    const s = setup(
      [
        { calls: [TASK], usage: u(1000, 20) },
        { text: "готово", usage: u(1100, 5) },
      ],
      [
        {
          text: "нашёл три файла",
          usage: u(700, 30),
          hold: async () => {
            live = s.runner.usageOf(s.thread.id);
          },
        },
      ],
    );
    expect((await s.ask()).usage).toEqual({ read: 1780, written: 55, sent: 2800 });
    // пока субагент пишет, его слова уже видны у родителя: 20 своих + 3
    expect(live?.written).toBe(23);
  });

  it("ветка наследует токены целых ходов, но не обрезанного", async () => {
    const { ask, thread } = setup([
      { text: "раз", usage: u(1000, 10) },
      { calls: ["look"], usage: u(1030, 10) },
      { text: "два", usage: u(1050, 10) },
    ]);
    await ask();
    const second = (await ask()).turnId;
    const usages = (id: string) =>
      store.eventsAfter(id, 0).flatMap((e) => (e.type === "turn/completed" ? [e.usage?.sent] : []));
    expect(usages(store.forkThread(thread.id).id)).toEqual([1000, 2080]);
    const last = store.history(thread.id).filter((h) => h.item.turnId === second);
    expect(usages(store.forkThread(thread.id, last.at(-1)?.item.id).id)).toEqual([1000, undefined]);
  });
});
