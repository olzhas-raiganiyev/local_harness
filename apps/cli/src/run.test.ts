import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DurableEvent } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, cwdOf, fakeModel, tempDir } from "./__tests__/fake.js";
import { UsageError } from "./config.js";
import { runCommand } from "./run.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-run-"));
});
afterEach(() => cleanup());

const env = () => ({ HARNESS_HOME: join(dir, "home") });

describe("harness run", () => {
  it("решает задачу: текст в stdout, вызовы в stderr, код 0, история в state.db", async () => {
    const io = captureIo();
    const model = fakeModel((req, i) =>
      i === 0
        ? {
            calls: [
              { name: "write_file", args: { path: join(cwdOf(req), "hello.txt"), content: "привет\n" } },
            ],
          }
        : { text: "Создал hello.txt" },
    );
    const code = await runCommand(["создай", "hello.txt"], {
      io,
      env: env(),
      cwd: dir,
      harness: { client: model, model: "fake-model" },
    });
    expect(code).toBe(0);
    expect(readFileSync(join(dir, "hello.txt"), "utf8")).toBe("привет\n");
    expect(io.stdout()).toBe("Создал hello.txt\n");
    expect(io.stderr()).toMatch(/fake-model · reasoning=none/);
    expect(io.stderr()).toMatch(/▸ write_file .*hello\.txt/);
    expect(io.stderr()).toMatch(/± create .*hello\.txt/);
    expect(io.stderr()).toMatch(/\[completed\] тред thr_/);
    // системный промпт — замороженный префикс с рабочей папкой
    expect(model.requests[0]?.messages[0]).toMatchObject({ role: "system" });
    expect(cwdOf(model.requests[0] as never)).toBeTruthy();
  });

  it("--thread продолжает разговор: модель видит прошлый ход", async () => {
    const io = captureIo();
    const deps = { io, env: env(), cwd: dir };
    const m1 = fakeModel(() => ({ text: "Запомнил: 42" }));
    await runCommand(["запомни 42"], { ...deps, harness: { client: m1, model: "m" } });
    const threadId = io.stderr().match(/тред (thr_\w+)/)?.[1] ?? "";
    const m2 = fakeModel(() => ({ text: "42" }));
    expect(
      await runCommand(["что я просил?", "--thread", threadId], {
        ...deps,
        harness: { client: m2, model: "m" },
      }),
    ).toBe(0);
    const texts = m2.requests[0]?.messages.map((m) => (typeof m.content === "string" ? m.content : "")) ?? [];
    expect(texts).toContain("запомни 42");
    expect(texts).toContain("Запомнил: 42");
  });

  it("--json: каждая строка stdout — валидное событие протокола", async () => {
    const io = captureIo();
    await runCommand(["привет", "--json"], {
      io,
      env: env(),
      cwd: dir,
      harness: { client: fakeModel(() => ({ text: "hi" })), model: "m" },
    });
    const lines = io.stdout().trim().split("\n");
    expect(lines.length).toBeGreaterThan(4);
    for (const l of lines) DurableEvent.parse(JSON.parse(l));
    expect(JSON.parse(lines.at(-1) ?? "{}")).toMatchObject({ type: "turn/completed", status: "completed" });
  });

  it("ошибка модели → код 1; пустая задача и чужой тред → UsageError", async () => {
    const io = captureIo();
    const deps = { io, env: env(), cwd: dir };
    expect(
      await runCommand(["x"], {
        ...deps,
        harness: { client: fakeModel(() => ({ fail: "boom" })), model: "m" },
      }),
    ).toBe(1);
    expect(io.stderr()).toMatch(/\[failed\].*boom/);
    await expect(runCommand([], deps)).rejects.toBeInstanceOf(UsageError);
    await expect(
      runCommand(["x", "--thread", "thr_nope"], {
        ...deps,
        harness: { client: fakeModel(() => ({})), model: "m" },
      }),
    ).rejects.toThrow(/не найден/);
    await expect(runCommand(["x", "--effort", "max"], deps)).rejects.toThrow(/--effort/);
  });

  it("Ctrl+C прерывает ход → код 130", async () => {
    const io = captureIo();
    let fire: (() => void) | undefined;
    const model = fakeModel(() => {
      setTimeout(() => fire?.(), 0);
      return { calls: [{ name: "bash", args: { command: "sleep 20" } }] };
    });
    const started = Date.now();
    const code = await runCommand(["долго"], {
      io,
      env: env(),
      cwd: dir,
      harness: { client: model, model: "m" },
      onInterrupt: (h) => {
        fire = h;
        return () => {};
      },
    });
    expect(code).toBe(130);
    expect(Date.now() - started).toBeLessThan(10_000);
    expect(io.stderr()).toMatch(/прерываю ход/);
  });
});
