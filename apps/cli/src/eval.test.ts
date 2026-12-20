import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, cwdOf, fakeModel, tempDir } from "./__tests__/fake.js";
import { evalCommand } from "./eval.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-eval-"));
});
afterEach(() => cleanup());

function task(id: string, checks: unknown[], fixture: Record<string, string> = {}, solve = "") {
  const t = join(dir, "tasks", id);
  mkdirSync(join(t, "fixture"), { recursive: true });
  writeFileSync(
    join(t, "task.json"),
    JSON.stringify({ id, category: id.split("-")[0], prompt: `сделай ${id}`, checks }),
  );
  for (const [k, v] of Object.entries(fixture)) writeFileSync(join(t, "fixture", k), v);
  writeFileSync(join(t, "solve.sh"), `#!/usr/bin/env bash\nset -e\n${solve}\n`);
}

describe("harness eval", () => {
  beforeEach(() => {
    task(
      "files-01-copy",
      [{ type: "file_equals", path: "out.txt", text: "ok" }],
      { "in.txt": "ok" },
      "cp in.txt out.txt",
    );
    task("disc-01-answer", [
      { type: "answer_contains", text: "42" },
      { type: "max_tool_calls", n: 0 },
    ]);
  });

  it("прогон: модель решает одну задачу из двух; отчёты JSON/MD и трейсы", async () => {
    const io = captureIo();
    const model = fakeModel((req) => {
      const ws = cwdOf(req);
      const last = req.messages.at(-1);
      if (existsSync(join(ws, "in.txt")) && last?.role === "user") {
        return { calls: [{ name: "write_file", args: { path: join(ws, "out.txt"), content: "ok" } }] };
      }
      return { text: last?.role === "tool" ? "готово" : "не знаю" };
    });
    const code = await evalCommand(["--tasks-dir", "tasks"], {
      io,
      env: {},
      cwd: dir,
      stamp: "T1",
      harness: { client: model, model: "fake/m-1.5" },
    });
    expect(code).toBe(1);
    expect(io.stdout()).toMatch(/✅ files-01-copy/);
    expect(io.stdout()).toMatch(/❌ disc-01-answer .*answer_contains/);
    expect(io.stdout()).toMatch(/Итог: 1\/2/);
    const results = readdirSync(join(dir, "evals", "results"));
    expect(results.sort()).toEqual(["harness-fake_m-1.5-none-T1.json", "harness-fake_m-1.5-none-T1.md"]);
    const report = JSON.parse(
      readFileSync(join(dir, "evals", "results", "harness-fake_m-1.5-none-T1.json"), "utf8"),
    );
    expect(report.summary).toMatchObject({
      harness: "ts",
      passed: 1,
      tasks: 2,
      tool_calls: 1,
      invalid_calls: 0,
    });
    expect(report.summary.max_prompt_tokens).toBeGreaterThan(100);
    const trace = readFileSync(join(dir, "evals", "runs", "T1", "files-01-copy", "trace.jsonl"), "utf8")
      .trim()
      .split("\n");
    expect(JSON.parse(trace[0] ?? "{}").type).toBe("thread/started");
    // системный промпт как у мини-агента фазы 0
    expect(String(model.requests[0]?.messages[0]?.content)).toMatch(/^Ты агент, который выполняет задачи/);
  });

  it("маски и --parallel", async () => {
    const io = captureIo();
    const model = fakeModel(() => ({ text: "42" }));
    const code = await evalCommand(["disc-*", "--tasks-dir", "tasks", "--parallel", "2"], {
      io,
      env: {},
      cwd: dir,
      stamp: "T2",
      harness: { client: model, model: "m" },
    });
    expect(code).toBe(0);
    expect(io.stdout()).toMatch(/Итог: 1\/1/);
  });

  it("--context: промпт больше окна → ход падает, overflows в отчёте и ctxN в имени", async () => {
    const io = captureIo();
    const model = fakeModel(() => ({ text: "42" }));
    const code = await evalCommand(["disc-*", "--tasks-dir", "tasks", "--context", "50"], {
      io,
      env: {},
      cwd: dir,
      stamp: "T3",
      harness: { client: model, model: "m" },
    });
    expect(code).toBe(1);
    expect(io.stdout()).toMatch(/окно 50/);
    expect(io.stdout()).toMatch(/context_overflow/);
    const report = JSON.parse(
      readFileSync(join(dir, "evals", "results", "harness-ctx50-m-none-T3.json"), "utf8"),
    );
    expect(report.summary).toMatchObject({ context_window: 50, overflows: 1, passed: 0 });
    expect(report.rows[0]).toMatchObject({ overflow: true, pass: false });
  });

  it("--set: неизвестный набор → UsageError", async () => {
    await expect(
      evalCommand(["--set", "v9", "--self-test"], { io: captureIo(), env: {}, cwd: dir }),
    ).rejects.toThrow(/--set/);
  });

  it("--self-test на синтетических задачах", async () => {
    const io = captureIo();
    expect(
      await evalCommand(["files-*", "--self-test", "--tasks-dir", "tasks"], {
        io,
        env: {},
        cwd: dir,
        stamp: "T3",
      }),
    ).toBe(0);
    expect(io.stdout()).toMatch(/files-01-copy +эталон=pass +без решения=fail/);
  });

  it("--self-test на настоящем наборе evals/tasks совпадает с Python: 24/24", async () => {
    const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const io = captureIo();
    const stamp = `selftest-${process.pid}`;
    try {
      const code = await evalCommand(["--self-test"], { io, env: {}, cwd: repo, stamp });
      expect(io.stdout()).toMatch(/Итог самопроверки: 24\/24/);
      expect(code).toBe(0);
    } finally {
      rmSync(join(repo, "evals", "runs", stamp), { recursive: true, force: true });
    }
  }, 60_000);
});
