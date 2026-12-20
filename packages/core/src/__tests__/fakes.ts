import type { ChatRequest, ChatResult, ModelClient, StreamEvent, ToolCall, ToolSchema } from "@harness/model";
import { ModelError } from "@harness/model";
import type { ApprovalAction } from "@harness/protocol";
import type { ToolContext, ToolHost, ToolInvocation, ToolOutcome } from "../tool-host.js";

export interface Reply {
  text?: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  /** Повиснуть до прерывания (после выдачи текста). */
  hang?: boolean;
  /** Подождать этот промис перед итогом. */
  waitFor?: Promise<unknown>;
  error?: ModelError;
}

type Script = Reply[] | ((req: ChatRequest, index: number) => Reply);

const tick = () => new Promise<void>((r) => setImmediate(r));

function aborted(): ModelError {
  return new ModelError("aborted", "Запрос отменён");
}

/** Модель по сценарию: отвечает заранее заданными репликами, запоминает запросы. */
export class FakeModel implements ModelClient {
  readonly requests: ChatRequest[] = [];
  private readonly script: Script;

  constructor(script: Script) {
    this.script = script;
  }

  async *stream(
    req: ChatRequest,
    opts: { signal?: AbortSignal } = {},
  ): AsyncGenerator<StreamEvent, ChatResult> {
    const index = this.requests.length;
    this.requests.push(structuredClone(req));
    const reply =
      typeof this.script === "function"
        ? this.script(req, index)
        : (this.script[index] ?? this.script[this.script.length - 1] ?? {});
    const signal = opts.signal;
    if (reply.error) throw reply.error;
    for (const part of chunks(reply.reasoning)) {
      await tick();
      if (signal?.aborted) throw aborted();
      yield { type: "reasoning", delta: part };
    }
    for (const part of chunks(reply.text)) {
      await tick();
      if (signal?.aborted) throw aborted();
      yield { type: "text", delta: part };
    }
    if (reply.waitFor) await reply.waitFor;
    if (reply.hang) {
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        signal?.addEventListener("abort", () => resolve(), { once: true });
      });
      throw aborted();
    }
    await tick();
    if (signal?.aborted) throw aborted();
    const result: ChatResult = {
      content: reply.text ?? "",
      reasoning: reply.reasoning ?? "",
      toolCalls: reply.toolCalls ?? [],
      finishReason: reply.toolCalls?.length ? "tool_calls" : "stop",
      usage: null,
      timings: { ttftMs: 1, totalMs: 1 },
    };
    yield { type: "done", result };
    return result;
  }

  async chat(req: ChatRequest, opts: { signal?: AbortSignal } = {}): Promise<ChatResult> {
    const gen = this.stream(req, opts);
    for (;;) {
      const r = await gen.next();
      if (r.done) return r.value;
    }
  }
}

function chunks(text: string | undefined): string[] {
  if (!text) return [];
  const out: string[] = [];
  for (let i = 0; i < text.length; i += 4) out.push(text.slice(i, i + 4));
  return out;
}

export interface FakeTool {
  parameters?: Record<string, unknown>;
  run: (args: Record<string, unknown>, ctx: ToolContext) => Promise<ToolOutcome>;
  approval?: (call: ToolInvocation) => ApprovalAction | null;
}

/** Набор инструментов для тестов; calls — журнал фактических выполнений. */
export function makeTools(defs: Record<string, FakeTool>): ToolHost & { calls: ToolInvocation[] } {
  const calls: ToolInvocation[] = [];
  const schemas: ToolSchema[] = Object.entries(defs).map(([name, d]) => ({
    name,
    description: `Тестовый инструмент ${name}`,
    parameters: d.parameters ?? { type: "object", properties: {} },
  }));
  return {
    calls,
    schemas: () => schemas,
    approval: (call) => defs[call.name]?.approval?.(call) ?? null,
    execute: async (call, ctx) => {
      calls.push(call);
      const def = defs[call.name];
      if (!def) throw new Error(`нет ${call.name}`);
      return def.run(call.args, ctx);
    },
  };
}

export const echoTool: FakeTool = {
  parameters: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
  run: async (args) => ({
    content: `echo: ${String(args.text)}`,
    metadata: { len: String(args.text).length },
  }),
};

/** Промис, который можно разрешить снаружи. */
export function deferred<T = void>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

export function call(name: string, args: Record<string, unknown> = {}, id?: string): ToolCall {
  return {
    id: id ?? `call_${name}_${Math.random().toString(36).slice(2, 8)}`,
    name,
    arguments: JSON.stringify(args),
  };
}

/** Ждёт условия (опрос), чтобы тесты не зависели от точных таймингов. */
export async function waitUntil(cond: () => boolean, ms = 5000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error("waitUntil: не дождались");
    await new Promise((r) => setTimeout(r, 5));
  }
}
