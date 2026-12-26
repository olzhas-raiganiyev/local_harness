import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RpcClient } from "@harness/protocol";
import { afterAll, expect, it } from "vitest";
import { FakeModel, makeTools } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { openHarness } from "./harness.js";
import { ApprovalBroker, RpcServer } from "./server/rpc-server.js";

const dir = mkdtempSync(join(tmpdir(), "harness-preview-rpc-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

// сам перевод через LibreOffice проверяет packages/tools/src/preview.test.ts
it("document/preview (U-05): причина словами, а не ошибкой запроса; лишний вид не принимаем", async () => {
  const h = await openHarness({
    baseUrl: "http://127.0.0.1:9/v1",
    dbPath: join(dir, "state.db"),
    model: "fake",
    client: new FakeModel([]),
    toolHost: makeTools({}),
    documentsEnv: join(dir, "нет-окружения"),
  });
  const pair = memoryPair();
  new RpcServer(h, new ApprovalBroker()).connect(pair.server);
  const client = new RpcClient(pair.client, { timeoutMs: 5000 });
  try {
    expect(await client.request("document/preview", { path: join(dir, "нет.docx"), as: "pdf" })).toEqual({
      problem: "Файла больше нет на месте.",
    });
    const book = join(dir, "цены.xlsx");
    writeFileSync(book, "не книга");
    expect(await client.request("document/preview", { path: book, as: "table" })).toMatchObject({
      need: "docs",
    });
    await expect(client.request("document/preview", { path: book, as: "html" as "pdf" })).rejects.toThrow();
  } finally {
    await h.close();
  }
});
