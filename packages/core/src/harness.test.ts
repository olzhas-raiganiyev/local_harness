import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { FakeModel } from "./__tests__/fakes.js";
import { approvalPolicy, bashRule, defaultSystemPrompt, HarnessConfigError, openHarness } from "./harness.js";

const dir = mkdtempSync(join(tmpdir(), "harness-open-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("openHarness", () => {
  it("собирает runner с профилем модели и замороженным промптом", async () => {
    const model = new FakeModel([{ text: "ok" }]);
    const steps: number[] = [];
    const h = await openHarness({
      baseUrl: "http://127.0.0.1:9/v1",
      dbPath: join(dir, "a", "state.db"),
      model: "qwen/qwen3.8-27b",
      client: model,
      onStep: (s) => steps.push(s.promptTokens ?? -1),
    });
    expect(h.profile.id).toBe("qwen3.8-27b");
    expect(h.reasoningEffort).toBe("none");
    h.runner.start();
    const t = h.store.createThread({ cwd: dir, model: h.model });
    h.runner.submit(t.id, { text: "hi" });
    await h.runner.idle();
    const req = model.requests[0];
    expect(req?.messages[0]).toEqual({ role: "system", content: defaultSystemPrompt(t) });
    expect(req?.maxTokens).toBe(4096);
    expect(req?.tools?.map((x) => x.name)).toContain("todo");
    expect(steps).toHaveLength(1);
    await h.close();
  });

  it("без --model берёт загруженную LLM из LM Studio", async () => {
    const server = createServer((_req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(
        JSON.stringify({
          models: [
            { type: "embedding", key: "emb", loaded_instances: [{ id: "e" }] },
            {
              type: "llm",
              key: "qwen/qwen9",
              loaded_instances: [{ id: "q", config: { context_length: 8192 } }],
            },
          ],
        }),
      );
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      const h = await openHarness({ baseUrl: `http://127.0.0.1:${port}/v1`, dbPath: ":memory:" });
      expect(h.model).toBe("qwen/qwen9");
      expect(h.profile.id).toBe("default");
      await h.close();
    } finally {
      server.close();
    }
  });

  it("сервер недоступен → понятная ошибка с подсказкой про HARNESS_BASE_URL", async () => {
    await expect(openHarness({ baseUrl: "http://127.0.0.1:9/v1", dbPath: ":memory:" })).rejects.toThrow(
      HarnessConfigError,
    );
    await expect(openHarness({ baseUrl: "http://127.0.0.1:9/v1", dbPath: ":memory:" })).rejects.toThrow(
      /HARNESS_BASE_URL/,
    );
  });
});

describe("политика одобрений", () => {
  it("ask-bash спрашивает только про bash; auto — ни о чём", () => {
    const ask = approvalPolicy("ask-bash");
    expect(ask({ callId: "c", name: "read_file", args: { path: "/a" } })).toBeNull();
    expect(ask({ callId: "c", name: "bash", args: { command: "ls -la" } })).toMatchObject({
      kind: "command",
      summary: "bash: ls -la",
      rule: "bash:ls",
    });
    expect(approvalPolicy("auto")({ callId: "c", name: "bash", args: { command: "ls" } })).toBeNull();
  });

  it("составная команда — правило на всю команду, а не на первое слово", () => {
    expect(bashRule("python3 -m pytest -q")).toBe("bash:python3");
    expect(bashRule("cd /w && python3 -m unittest")).toBe("bash=cd /w && python3 -m unittest");
    expect(bashRule("cat a | sh")).toMatch(/^bash=/);
    expect(bashRule("echo $(whoami)")).toMatch(/^bash=/);
    expect(bashRule("ls > out.txt")).toMatch(/^bash=/);
  });
});
