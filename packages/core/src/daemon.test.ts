import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { connectWebSocket, type DurableEvent, RpcClient } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { waitUntil } from "./__tests__/fakes.js";
import { daemonInfoPath, readDaemonInfo } from "./server/daemon.js";

const home = mkdtempSync(join(tmpdir(), "harness-daemon-"));
const ws = mkdtempSync(join(tmpdir(), "harness-daemon-ws-"));
const marker = join(home, "marker.log");
const children: ChildProcess[] = [];
afterAll(() => {
  for (const c of children) c.kill("SIGKILL");
  rmSync(home, { recursive: true, force: true });
  rmSync(ws, { recursive: true, force: true });
});
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

function startChild(mode: "hang" | "reply"): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      "--no-warnings",
      "--import",
      here("./__tests__/ts-resolve.mjs"),
      here("./__tests__/daemon-child.ts"),
      home,
      mode,
      marker,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  children.push(child);
  let err = "";
  child.stderr?.on("data", (b: Buffer) => {
    err += b.toString();
  });
  return new Promise((resolve, reject) => {
    child.stdout?.on("data", (b: Buffer) => {
      if (b.toString().includes("ready")) resolve(child);
    });
    child.on("exit", (code) => reject(new Error(`демон вышел (${code}): ${err}`)));
    setTimeout(() => reject(new Error(`демон не стартовал: ${err}`)), 10_000);
  });
}

async function connect(): Promise<{ client: RpcClient; events: DurableEvent[] }> {
  const info = readDaemonInfo(home);
  if (!info) throw new Error("нет daemon.json");
  const client = new RpcClient(await connectWebSocket(`${info.url}?ticket=${info.ticket}`));
  const events: DurableEvent[] = [];
  client.onNotification("thread/event", (e) => events.push(e));
  return { client, events };
}

describe("harnessd: kill -9 посреди хода и переподключение UI", () => {
  it("демон падает, перезапускается, клиент догоняет по replay, сессия жива", async () => {
    const first = await startChild("hang");
    const info = readDaemonInfo(home);
    expect(info?.url).toMatch(/^ws:\/\/127\.0\.0\.1:/);
    expect(statSync(daemonInfoPath(home)).mode & 0o777).toBe(0o600);

    // клиент (UI) начинает ход; инструмент повисает
    const a = await connect();
    let lastSeq = 0;
    a.client.onNotification("thread/event", (e) => {
      lastSeq = e.seq;
    });
    const { thread } = await a.client.request("thread/start", { cwd: ws });
    const { turnId } = await a.client.request("turn/start", { threadId: thread.id, text: "сделай опасное" });
    await waitUntil(() => existsSync(marker), 10_000);
    const disconnected = new Promise<string>((r) => a.client.onClose(r));

    const exited = new Promise((r) => first.once("exit", r));
    first.kill("SIGKILL");
    await Promise.all([disconnected, exited]); // UI видит обрыв
    expect(readDaemonInfo(home)).toBeNull(); // файл устарел: pid мёртв

    // демон поднимается снова (у UI — автоперезапуск), клиент переподключается
    await startChild("reply");
    const b = await connect();
    const resumed = await b.client.request("thread/resume", { threadId: thread.id });
    expect(resumed.lastSeq).toBeGreaterThan(lastSeq);
    const replay = await b.client.request("thread/events", { threadId: thread.id, after: lastSeq });
    expect(replay.events.map((e) => e.seq)).toEqual(
      Array.from({ length: replay.events.length }, (_, i) => lastSeq + 1 + i),
    );
    expect(replay.events).toContainEqual(
      expect.objectContaining({
        type: "item/completed",
        item: expect.objectContaining({ type: "toolCall", status: "failed" }),
      }),
    );
    expect(replay.events).toContainEqual(
      expect.objectContaining({ type: "turn/completed", turnId, status: "failed" }),
    );

    // сессия продолжается в том же треде
    const next = await b.client.request("turn/start", { threadId: thread.id, text: "продолжай" });
    await waitUntil(
      () => b.events.some((e) => e.type === "turn/completed" && e.turnId === next.turnId),
      10_000,
    );
    expect(b.events.find((e) => e.type === "turn/completed" && e.turnId === next.turnId)).toMatchObject({
      status: "completed",
    });
    expect(readFileSync(marker, "utf8")).toBe("run\n"); // инструмент не переигрывался
    b.client.close();
  }, 30_000);

  it("второй демон на том же home не стартует", async () => {
    if (!readDaemonInfo(home)) await startChild("reply");
    await expect(startChild("reply")).rejects.toThrow(/уже запущен/);
  }, 15_000);
});
