import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcClient } from "@harness/protocol";
import { afterAll, expect, it } from "vitest";
import { FakeModel, makeTools } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { Journal } from "./journal.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";

const dir = mkdtempSync(join(tmpdir(), "harness-dictation-rpc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

async function open(documentsEnv: string, model = new FakeModel([])) {
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: join(dir, "state.db"),
    model: "fake",
    client: model,
    toolHost: makeTools({}),
    documentsEnv,
    journal: new Journal({ dir: join(dir, "logs"), server: "http://127.0.0.1:9/v1" }),
  });
  const pair = memoryPair();
  new RpcServer(h, new ApprovalBroker()).connect(pair.server);
  return { h, client: new RpcClient(pair.client, { timeoutMs: 5000 }) };
}

// сам Whisper проверяет packages/tools/src/dictation.test.ts
it("dictation/* (U-02): не установлено — причина словами, а не ошибка запроса", async () => {
  const { h, client } = await open(join(dir, "нет-окружения"));
  try {
    expect(await client.request("dictation/prepare", {})).toMatchObject({ need: "audio" });
    const wav = join(dir, "a.wav");
    writeFileSync(wav, "x");
    expect(await client.request("dictation/text", { path: wav })).toMatchObject({ need: "audio" });
    await expect(client.request("dictation/text", { path: "a.wav" })).rejects.toThrow();
  } finally {
    await h.close();
  }
});

it("вместо Python — скрипт: подсказка из поля и чата доходит, слов человека в журнале нет", async () => {
  const env = join(dir, "env");
  for (const d of ["bin", "model"]) mkdirSync(join(env, d), { recursive: true });
  for (const f of ["config.json", "weights.safetensors"]) writeFileSync(join(env, "model", f), "");
  writeFileSync(join(env, "whisper.json"), JSON.stringify({ model: join(env, "model") }));
  writeFileSync(
    join(env, "bin", "python"),
    `#!/bin/bash
echo '{"ready":true}'
while IFS= read -r q; do echo "{\\"id\\":1,\\"text\\":\\"$(sed 's/.*"hint":"\\([^"]*\\)".*/\\1/' <<<"$q")\\"}"; done
`,
  );
  chmodSync(join(env, "bin", "python"), 0o755);
  const { h, client } = await open(env, new FakeModel([{ text: "Есть и флакон Creed Absolu." }]));
  try {
    const { thread } = await client.request("thread/start", { cwd: dir });
    await client.request("turn/start", { threadId: thread.id, text: "Сравни цены на Creed Aventus" });
    await expect
      .poll(() => h.store.history(thread.id).some((e) => e.item.type === "agentMessage"))
      .toBe(true);
    const wav = join(dir, "b.wav");
    writeFileSync(wav, "x");
    const r = await client.request("dictation/text", {
      path: wav,
      threadId: thread.id,
      draft: "Запиши в Excel",
    });
    expect(r).toEqual({ text: "Excel, Creed Absolu, Creed Aventus, Tulpar AI." });
    const day = new Date().toLocaleDateString("sv");
    expect(readFileSync(join(dir, "logs", `${day}.jsonl`), "utf8")).not.toContain("Запиши в Excel");
  } finally {
    await h.close();
  }
});
