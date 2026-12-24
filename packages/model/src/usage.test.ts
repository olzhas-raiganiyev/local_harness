import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { ChatCompletionsClient } from "./chat-completions.js";

it("кэш и рассуждения из usage, если сервер их сообщает (U-01)", async () => {
  const usage = {
    prompt_tokens: 100,
    completion_tokens: 20,
    prompt_tokens_details: { cached_tokens: 80 },
    completion_tokens_details: { reasoning_tokens: 15 },
  };
  const srv = createServer((_q, r) => {
    r.writeHead(200, { "content-type": "text/event-stream" });
    r.end(`data: ${JSON.stringify({ choices: [], usage })}\n\ndata: [DONE]\n\n`);
  }).listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  try {
    const client = new ChatCompletionsClient({
      baseUrl: `http://127.0.0.1:${(srv.address() as AddressInfo).port}/v1`,
    });
    const res = await client.chat({ model: "m", messages: [{ role: "user", content: "?" }] });
    expect(res.usage).toEqual({
      promptTokens: 100,
      completionTokens: 20,
      cachedTokens: 80,
      reasoningTokens: 15,
    });
  } finally {
    srv.close();
  }
});
