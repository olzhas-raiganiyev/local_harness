import { afterEach, describe, expect, it } from "vitest";
import { startServer } from "./__tests__/server.js";
import { discoverModels, pickLoadedLlm, serverOrigin } from "./discovery.js";
import { profileFor } from "./profiles.js";

let close: (() => Promise<void>) | undefined;
afterEach(async () => {
  await close?.();
  close = undefined;
});

describe("discoverModels", () => {
  it("LM Studio REST: контекст, слоты, возможности", async () => {
    let auth: string | undefined;
    const s = await startServer((req, _b, res) => {
      auth = req.headers.authorization;
      if (req.url !== "/api/v1/models") {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          models: [
            {
              type: "llm",
              key: "qwen/qwen4-35b-a3b",
              loaded_instances: [],
              capabilities: { trained_for_tool_use: true },
            },
            {
              type: "llm",
              key: "qwen/qwen3.8-27b",
              display_name: "Qwen3.8 27B",
              format: "mlx",
              quantization: { name: "6bit" },
              max_context_length: 262144,
              loaded_instances: [{ id: "qwen/qwen3.8-27b", config: { context_length: 140032, parallel: 4 } }],
              capabilities: {
                vision: true,
                trained_for_tool_use: true,
                reasoning: { allowed_options: ["off", "low"], default: "xhigh" },
              },
            },
          ],
        }),
      );
    });
    close = s.close;
    const d = await discoverModels(s.url, { apiKey: "tok" });
    expect(d.source).toBe("lmstudio");
    expect(auth).toBe("Bearer tok");
    const loaded = pickLoadedLlm(d);
    expect(loaded?.key).toBe("qwen/qwen3.8-27b");
    expect(loaded?.loaded[0]).toEqual({ id: "qwen/qwen3.8-27b", contextLength: 140032, parallel: 4 });
    expect(loaded?.capabilities).toEqual({
      vision: true,
      toolUse: true,
      reasoning: { options: ["off", "low"], default: "xhigh" },
    });
  });

  it("не LM Studio → fallback на /v1/models", async () => {
    const s = await startServer((req, _b, res) => {
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ data: [{ id: "llama" }] }));
        return;
      }
      res.writeHead(404).end();
    });
    close = s.close;
    const d = await discoverModels(s.url);
    expect(d.source).toBe("openai");
    expect(d.models.map((m) => m.key)).toEqual(["llama"]);
  });

  it("401 → понятная ошибка про токен", async () => {
    const s = await startServer((_r, _b, res) => {
      res.writeHead(401).end();
    });
    close = s.close;
    await expect(discoverModels(s.url)).rejects.toThrow(/авторизация/);
  });
});

describe("helpers", () => {
  it("serverOrigin убирает /v1", () => {
    expect(serverOrigin("http://localhost:1235/v1")).toBe("http://localhost:1235");
    expect(serverOrigin("http://localhost:1235/v1/")).toBe("http://localhost:1235");
  });

  it("profileFor находит профиль или default", () => {
    expect(profileFor("qwen/qwen3.8-27b").id).toBe("qwen3.8-27b");
    expect(profileFor("qwen/qwen3.8-27b").reasoning.mechanical).toBe("none");
    expect(profileFor("some/other").id).toBe("default");
  });
});
