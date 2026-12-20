import { join } from "node:path";
import { connectWebSocket, RpcClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, fakeModel, tempDir } from "./__tests__/fake.js";
import { daemonCommand } from "./daemon.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-d-"));
});
afterEach(() => cleanup());

describe("harness daemon", () => {
  it("стартует, принимает клиента по тикету, --status, останавливается и убирает daemon.json", async () => {
    const io = captureIo();
    const env = { HARNESS_HOME: join(dir, "home") };
    let stop: () => void = () => {};
    const running = daemonCommand(["--approval", "auto"], {
      io,
      env,
      harness: { client: fakeModel(() => ({ text: "ok" })), model: "fake" },
      waitForStop: () =>
        new Promise((r) => {
          stop = r;
        }),
    });
    await new Promise((r) => setTimeout(r, 200));
    expect(io.stderr()).toMatch(/harnessd: ws:\/\/127\.0\.0\.1:\d+\/ · модель fake · одобрения auto/);

    const status = captureIo();
    expect(await daemonCommand(["--status"], { io: status, env })).toBe(0);
    expect(status.stdout()).toMatch(/^запущен: pid \d+/);

    const { readFileSync } = await import("node:fs");
    const info = JSON.parse(readFileSync(join(dir, "home", "daemon.json"), "utf8"));
    const client = new RpcClient(await connectWebSocket(`${info.url}?ticket=${info.ticket}`));
    const { thread } = await client.request("thread/start", { cwd: dir });
    expect(thread.model).toBe("fake");
    client.close();

    stop();
    expect(await running).toBe(0);
    const after = captureIo();
    expect(await daemonCommand(["--status"], { io: after, env })).toBe(1);
  });

  it("неверный --approval → UsageError", async () => {
    await expect(daemonCommand(["--approval", "never"], { io: captureIo(), env: {} })).rejects.toThrow(
      /ask-bash или auto/,
    );
  });
});
