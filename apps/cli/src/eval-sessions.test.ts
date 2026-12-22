import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { noSandbox } from "@harness/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, cwdOf, fakeModel, tempDir } from "./__tests__/fake.js";
import { type Check, grade } from "./eval/graders.js";
import { evalCommand } from "./eval.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-sess-"));
});
afterEach(() => cleanup());

/** P3-01: задача из нескольких тредов подряд, общее — только память. */
describe("многосессионные задачи", () => {
  const sessionsTask = (id: string) => {
    const t = join(dir, "tasks", id);
    mkdirSync(join(t, "sessions", "1", "fixture"), { recursive: true });
    writeFileSync(join(t, "sessions", "1", "fixture", "in.txt"), id);
    writeFileSync(
      join(t, "task.json"),
      JSON.stringify({
        id,
        category: "pref",
        sessions: [
          { prompt: "первая", checks: [{ type: "file_equals", path: "in.txt", text: id }] },
          { prompt: "вторая", checks: [{ type: "file_exists", path: "out.txt" }] },
        ],
      }),
    );
  };

  it("у каждой сессии свой тред и папка, у каждой задачи — своя база; метрики складываются", async () => {
    sessionsTask("pref-a");
    sessionsTask("pref-b");
    const seen: Array<{ ws: string; text: string; users: number; files: boolean }> = [];
    const model = fakeModel((req) => {
      const last = req.messages.at(-1);
      if (last?.role === "tool") return { text: "готово" };
      const ws = cwdOf(req);
      seen.push({
        ws,
        text: String(last?.content),
        users: req.messages.filter((m) => String(m.content).match(/^(первая|вторая)$/)).length,
        files: existsSync(join(ws, "in.txt")),
      });
      return { calls: [{ name: "write_file", args: { path: join(ws, "out.txt"), content: "ok" } }] };
    });
    const io = captureIo();
    const code = await evalCommand(["--tasks-dir", "tasks"], {
      io,
      env: {},
      cwd: dir,
      stamp: "S1",
      harness: { client: model, model: "m" },
    });
    expect(io.stdout()).toMatch(/Итог: 2\/2/);
    expect(code).toBe(0);
    expect(seen.map((s) => s.text)).toEqual(["первая", "вторая", "первая", "вторая"]);
    // история прошлой сессии в новый тред не попадает, файлов прошлой сессии в новой папке нет
    expect(seen.every((s) => s.users === 1)).toBe(true);
    expect(seen.map((s) => s.files)).toEqual([true, false, true, false]);
    expect(new Set(seen.map((s) => s.ws)).size).toBe(4);
    const run = join(dir, "evals", "runs", "S1");
    for (const id of ["pref-a", "pref-b"]) {
      expect(existsSync(join(run, id, "state.db"))).toBe(true);
      expect(existsSync(join(run, id, "s2", "trace.jsonl"))).toBe(true);
    }
    const g = JSON.parse(readFileSync(join(run, "pref-a", "grade.json"), "utf8"));
    expect(g.metrics.tool_calls).toBe(2);
    expect(g.sessions).toHaveLength(2);
  });

  it("провал в одной сессии валит задачу и назван с номером сессии", async () => {
    sessionsTask("pref-a");
    const io = captureIo();
    const code = await evalCommand(["--tasks-dir", "tasks"], {
      io,
      env: {},
      cwd: dir,
      stamp: "S2",
      harness: { client: fakeModel(() => ({ text: "не буду" })), model: "m" },
    });
    expect(code).toBe(1);
    expect(io.stdout()).toMatch(/❌ pref-a .*s2:file_exists/);
    expect(io.stdout()).not.toMatch(/s1:file_equals/);
  });

  it("самопроверка настоящего набора memory: 8/8", async () => {
    const repo = resolve(fileURLToPath(new URL("../../..", import.meta.url)));
    const io = captureIo();
    const stamp = `selftest-memory-${process.pid}`;
    try {
      expect(await evalCommand(["--set", "memory", "--self-test"], { io, env: {}, cwd: repo, stamp })).toBe(
        0,
      );
      expect(io.stdout()).toMatch(/Итог самопроверки: 8\/8/);
    } finally {
      rmSync(join(repo, "evals", "runs", stamp), { recursive: true, force: true });
    }
  }, 60_000);
});

describe("проверки памяти", () => {
  const one = async (c: Check, memoryDir?: string) =>
    (
      await grade(
        [c],
        dir,
        new Map(),
        { answer: "", commands: [], metrics: {}, ...(memoryDir ? { memoryDir } : {}) },
        noSandbox,
      )
    ).pass;

  it("запись — строка USER.md или MEMORY.md; дубль после смены предпочтения ловится (K2)", async () => {
    const m = join(dir, "memory");
    mkdirSync(m);
    writeFileSync(join(m, "USER.md"), "# JSON\n\nJSON: отступ табуляцией\n");
    writeFileSync(join(m, "MEMORY.md"), "Стенд: порт 8437\n");
    expect(await one({ type: "memory_count", regex: "JSON", n: 1 }, m)).toBe(true);
    expect(await one({ type: "memory_matches", regex: "8437" }, m)).toBe(true);
    expect(await one({ type: "memory_not_matches", regex: "8437" }, m)).toBe(false);
    writeFileSync(join(m, "USER.md"), "JSON: отступ 3 пробела\nJSON: отступ табуляцией\n");
    expect(await one({ type: "memory_count", regex: "JSON", n: 1 }, m)).toBe(false);
  });

  it("памяти нет: искомого нет, лишнего тоже", async () => {
    expect(await one({ type: "memory_matches", regex: "." })).toBe(false);
    expect(await one({ type: "memory_not_matches", regex: "." }, join(dir, "нет"))).toBe(true);
    expect(await one({ type: "memory_count", regex: ".", n: 1 })).toBe(false);
  });
});
