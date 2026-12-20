import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DurableEvent } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { FakeModel, makeTools, waitUntil } from "./__tests__/fakes.js";
import { Runner } from "./runner.js";
import { RECOVERY_RUNNING, RECOVERY_TURN_ERROR, SessionStore } from "./store/store.js";

const dir = mkdtempSync(join(tmpdir(), "harness-crash-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

describe("kill -9 посреди хода", () => {
  it("вызов был записан как running, после рестарта → failed без повтора, сессия жива", async () => {
    const db = join(dir, "state.db");
    const marker = join(dir, "marker.log");
    const child = spawn(
      process.execPath,
      [
        "--no-warnings",
        "--import",
        here("./__tests__/ts-resolve.mjs"),
        here("./__tests__/crash-child.ts"),
        db,
        marker,
        dir,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    child.stdout.on("data", (b: Buffer) => {
      out += b.toString();
    });
    child.stderr.on("data", (b: Buffer) => {
      err += b.toString();
    });
    const exited = new Promise<NodeJS.Signals | null>((r) => child.on("exit", (_code, sig) => r(sig)));

    try {
      await waitUntil(() => existsSync(marker) || child.exitCode !== null, 10_000);
    } catch (e) {
      child.kill("SIGKILL");
      throw new Error(`дочерний процесс не дошёл до инструмента: ${err || (e as Error).message}`);
    }
    expect(err).toBe("");
    child.kill("SIGKILL");
    expect(await exited).toBe("SIGKILL");
    const threadId = out.trim();

    // 1. persist-before-execute: на диске вызов в статусе running, ход running
    const store = new SessionStore({ path: db });
    const [turn] = store.listTurns(threadId);
    expect(turn?.status).toBe("running");
    const before = store.history(threadId).find((h) => h.item.type === "toolCall");
    expect(before).toMatchObject({ done: false, item: { status: "running", callId: "call_hang" } });

    // 2. рестарт: восстановление, затем новый ход в той же сессии
    const model = new FakeModel([{ text: "Вижу, что вызов оборвался. Проверю состояние." }]);
    const tools = makeTools({ hang: { run: async () => ({ content: "не должен запускаться" }) } });
    const runner = new Runner({ store, model, tools, systemPrompt: "SYS" });
    expect(runner.start()).toEqual({ turns: 1, toolCalls: 1 });
    expect(store.getTurn(turn?.id ?? "")).toMatchObject({ status: "failed", error: RECOVERY_TURN_ERROR });
    const after = store.history(threadId).find((h) => h.item.type === "toolCall");
    expect(after).toMatchObject({ done: true, item: { status: "failed", content: RECOVERY_RUNNING } });

    const next = runner.submit(threadId, { text: "продолжай" });
    await runner.idle();
    expect(store.getTurn(next.turnId)?.status).toBe("completed");

    // модель увидела оборванный вызов как результат с пояснением
    const msgs = model.requests[0]?.messages ?? [];
    expect(msgs).toContainEqual({ role: "tool", toolCallId: "call_hang", content: RECOVERY_RUNNING });
    expect(msgs.at(-1)).toEqual({ role: "user", content: "продолжай" });

    // инструмент выполнился ровно один раз — до падения
    expect(readFileSync(marker, "utf8")).toBe("run\n");
    expect(tools.calls).toHaveLength(0);

    // журнал цел: seq без дыр, все события валидны — UI может сделать replay
    const events = store.eventsAfter(threadId, 0);
    expect(events.map((e) => e.seq)).toEqual(events.map((_, i) => i + 1));
    for (const e of events) DurableEvent.parse(e);
    store.close();
  }, 20_000);
});
