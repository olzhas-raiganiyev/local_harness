import { afterEach, describe, expect, it } from "vitest";
import { sse, startServer } from "./__tests__/server.js";
import { ChatCompletionsClient } from "./chat-completions.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

const req = { model: "m", messages: [{ role: "user" as const, content: "hi" }] };

describe("повторы запроса видны тому, кто спросил (U-06)", () => {
  it("каждая неудача перед повтором сообщается один раз, успех — нет", async () => {
    let hits = 0;
    const s = await startServer((_r, _b, res) => {
      if (++hits < 3) {
        res.writeHead(503);
        res.end("занят");
      } else sse(res, [{ choices: [{ delta: { content: "ок" }, finish_reason: "stop" }] }]);
    });
    close = s.close;
    const seen: [string, number][] = [];
    const client = new ChatCompletionsClient({ baseUrl: s.url, retryBaseMs: 1, maxRetries: 3 });
    for await (const _ of client.stream(req, { onRetry: (e, n) => seen.push([e.kind, n]) }));
    expect(hits).toBe(3);
    expect(seen).toEqual([
      ["http", 1],
      ["http", 2],
    ]);
  });
});
