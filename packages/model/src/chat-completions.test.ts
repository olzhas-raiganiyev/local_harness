import { afterEach, describe, expect, it, vi } from "vitest";
import { sse, startServer } from "./__tests__/server.js";
import { ChatCompletionsClient, toWireMessages } from "./chat-completions.js";
import { ModelError } from "./errors.js";
import type { StreamEvent } from "./types.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const req = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

describe("ChatCompletionsClient", () => {
  it("стрим текста и reasoning, usage, TTFT", async () => {
    let received: Record<string, unknown> = {};
    const s = await startServer((_r, body, res) => {
      received = JSON.parse(body);
      sse(res, [
        { choices: [{ delta: { reasoning_content: "думаю" } }] },
        { choices: [{ delta: { content: "При" } }] },
        { choices: [{ delta: { content: "вет" }, finish_reason: "stop" }] },
        { choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } },
      ]);
    });
    close = s.close;
    const client = new ChatCompletionsClient({ baseUrl: s.url, apiKey: "tok" });
    const events: StreamEvent[] = [];
    for await (const e of client.stream({ ...req, reasoningEffort: "none", maxTokens: 50 })) events.push(e);

    expect(events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta)).toEqual([
      "При",
      "вет",
    ]);
    const done = events.at(-1);
    expect(done?.type).toBe("done");
    if (done?.type !== "done") return;
    expect(done.result.content).toBe("Привет");
    expect(done.result.reasoning).toBe("думаю");
    expect(done.result.usage).toEqual({ promptTokens: 12, completionTokens: 3 });
    expect(done.result.finishReason).toBe("stop");
    expect(done.result.timings.ttftMs).not.toBeNull();
    expect(received.reasoning_effort).toBe("none");
    expect(received.max_tokens).toBe(50);
    expect(received.stream).toBe(true);
  });

  it("tool_calls собираются из дельт, разбитых по чанкам", async () => {
    const s = await startServer((_r, _b, res) =>
      sse(res, [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "read_file" } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"path":' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '"/a.txt"}' } }] } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [{ index: 1, id: "c2", function: { name: "list_dir", arguments: "{}" } }],
              },
              finish_reason: "tool_calls",
            },
          ],
        },
      ]),
    );
    close = s.close;
    const r = await new ChatCompletionsClient({ baseUrl: s.url }).chat(req);
    expect(r.toolCalls).toEqual([
      { id: "c1", name: "read_file", arguments: '{"path":"/a.txt"}' },
      { id: "c2", name: "list_dir", arguments: "{}" },
    ]);
    expect(r.finishReason).toBe("tool_calls");
  });

  it("повтор после 503, потом успех", async () => {
    let n = 0;
    const s = await startServer((_r, _b, res) => {
      n++;
      if (n < 3) {
        res.writeHead(503).end("busy");
        return;
      }
      sse(res, [{ choices: [{ delta: { content: "ok" } }] }]);
    });
    close = s.close;
    const r = await new ChatCompletionsClient({ baseUrl: s.url, retryBaseMs: 1 }).chat(req);
    expect(r.content).toBe("ok");
    expect(n).toBe(3);
  });

  it("400 не повторяется, сообщение сервера доходит до вызывающего", async () => {
    let n = 0;
    const s = await startServer((_r, _b, res) => {
      n++;
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid 'reasoning_effort' value: 'off'" } }));
    });
    close = s.close;
    const err = await new ChatCompletionsClient({ baseUrl: s.url, retryBaseMs: 1 }).chat(req).catch((e) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect(err.kind).toBe("http");
    expect(err.status).toBe(400);
    expect(err.message).toContain("reasoning_effort");
    expect(n).toBe(1);
  });

  it("сервер недоступен → network после повторов", async () => {
    const client = new ChatCompletionsClient({
      baseUrl: "http://127.0.0.1:9/v1",
      retryBaseMs: 1,
      maxRetries: 1,
    });
    const err = await client.chat(req).catch((e) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect(err.kind).toBe("network");
  });

  it("обрыв стрима → stream_interrupted", async () => {
    const s = await startServer((_r, _b, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: "нача" } }] })}\n\n`);
      setTimeout(() => res.socket?.destroy(), 20);
    });
    close = s.close;
    const err = await new ChatCompletionsClient({ baseUrl: s.url }).chat(req).catch((e) => e);
    expect(err).toBeInstanceOf(ModelError);
    expect(err.kind).toBe("stream_interrupted");
  });

  it("предел тишины задаёт timeoutMs, а не встроенные 300 с Node; причина видна в ошибке (BUG-027)", async () => {
    const chunk = (text: string) =>
      `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`;
    const s = await startServer((_r, _b, res) => {
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(chunk("до"));
      setTimeout(() => res.end(chunk("после")), 2500);
    });
    close = s.close;
    // общий предел ответа (AbortSignal) не должен сработать раньше предела тишины
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(new AbortController().signal);
    try {
      const [short, long] = await Promise.all([
        new ChatCompletionsClient({ baseUrl: s.url, timeoutMs: 1000 }).chat(req).catch((e) => e),
        new ChatCompletionsClient({ baseUrl: s.url, timeoutMs: 60_000 }).chat(req),
      ]);
      expect(short).toMatchObject({ kind: "stream_interrupted" });
      expect(short.message).toContain("Body Timeout");
      expect(long.content).toBe("допосле");
    } finally {
      timeout.mockRestore();
    }
  });

  it("отмена через AbortSignal", async () => {
    const s = await startServer(() => {
      /* никогда не отвечает */
    });
    close = s.close;
    const ac = new AbortController();
    const p = new ChatCompletionsClient({ baseUrl: s.url }).chat(req, { signal: ac.signal }).catch((e) => e);
    setTimeout(() => ac.abort(), 30);
    const err = await p;
    expect(err).toBeInstanceOf(ModelError);
    expect(err.kind).toBe("aborted");
  });
});

describe("toWireMessages", () => {
  it("assistant с tool_calls и ответ tool в формате OpenAI", () => {
    const wire = toWireMessages([
      { role: "assistant", content: null, toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }] },
      { role: "tool", toolCallId: "c1", content: "данные" },
    ]);
    expect(wire[0]).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [{ id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } }],
    });
    expect(wire[1]).toEqual({ role: "tool", tool_call_id: "c1", content: "данные" });
  });
});
