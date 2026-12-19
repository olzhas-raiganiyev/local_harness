/**
 * Интеграционные тесты против настоящего LM Studio. По умолчанию пропускаются.
 * Запуск (лёгкие запросы, reasoning none):
 *   HARNESS_IT_BASE_URL=http://localhost:1235/v1 pnpm --filter @harness/model test
 * Токен (если включена авторизация): LMSTUDIO_API_KEY.
 */
import { describe, expect, it } from "vitest";
import { ChatCompletionsClient } from "./chat-completions.js";
import { discoverModels, pickLoadedLlm } from "./discovery.js";
import { profileFor } from "./profiles.js";
import { validateToolArgs } from "./repair.js";
import type { ToolSchema } from "./types.js";

const BASE = process.env.HARNESS_IT_BASE_URL;
const KEY = process.env.LMSTUDIO_API_KEY;
const auth = KEY ? { apiKey: KEY } : {};

const READ: ToolSchema = {
  name: "read_file",
  description: 'Прочитать файл по абсолютному пути. Пример: {"path": "/Users/me/a.txt"}',
  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
};

describe.skipIf(!BASE)("LM Studio (интеграция)", () => {
  const base = BASE as string;

  async function model(): Promise<string> {
    const d = await discoverModels(base, auth);
    const m = pickLoadedLlm(d);
    if (!m) throw new Error("В LM Studio нет загруженной LLM");
    return m.key;
  }

  it("discovery видит загруженную модель с контекстом и tool use", async () => {
    const d = await discoverModels(base, auth);
    const m = pickLoadedLlm(d);
    expect(d.source).toBe("lmstudio");
    expect(m?.loaded[0]?.contextLength).toBeGreaterThan(0);
    expect(m?.capabilities.toolUse).toBe(true);
  });

  it("короткий ответ стримом, reasoning none", async () => {
    const key = await model();
    const client = new ChatCompletionsClient({ baseUrl: base, ...auth });
    let deltas = 0;
    let result: Awaited<ReturnType<typeof client.chat>> | undefined;
    for await (const e of client.stream({
      model: key,
      messages: [{ role: "user", content: "Столица Казахстана? Одно слово." }],
      reasoningEffort: profileFor(key).reasoning.mechanical,
      maxTokens: 30,
    })) {
      if (e.type === "text") deltas++;
      if (e.type === "done") result = e.result;
    }
    expect(deltas).toBeGreaterThan(0);
    expect(result?.content).toMatch(/Астана/i);
    expect(result?.reasoning).toBe("");
    expect(result?.usage?.promptTokens).toBeGreaterThan(0);
  });

  it("настоящий tool call с валидными аргументами", async () => {
    const key = await model();
    const client = new ChatCompletionsClient({ baseUrl: base, ...auth });
    const r = await client.chat({
      model: key,
      messages: [
        { role: "system", content: "Если нужен инструмент — вызови его, не описывай вызов текстом." },
        { role: "user", content: "Прочитай файл /Users/demo/README.md" },
      ],
      tools: [READ],
      reasoningEffort: "none",
      maxTokens: 200,
    });
    expect(r.toolCalls).toHaveLength(1);
    const check = validateToolArgs(r.toolCalls[0] as never, READ);
    expect(check).toEqual({ ok: true, args: { path: "/Users/demo/README.md" } });
  });

  it("ответ после результата инструмента — текстом", async () => {
    const key = await model();
    const r = await new ChatCompletionsClient({ baseUrl: base, ...auth }).chat({
      model: key,
      messages: [
        { role: "user", content: "Что в /Users/demo/README.md?" },
        {
          role: "assistant",
          content: null,
          toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path": "/Users/demo/README.md"}' }],
        },
        { role: "tool", toolCallId: "c1", content: "# Orion\nЛокальный агент для заметок." },
      ],
      tools: [READ],
      reasoningEffort: "none",
      maxTokens: 120,
    });
    expect(r.toolCalls).toHaveLength(0);
    expect(r.content).toMatch(/Orion/);
  });
});
