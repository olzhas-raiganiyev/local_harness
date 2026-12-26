import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, fakeModel, tempDir } from "./__tests__/fake.js";
import { evalCommand } from "./eval.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-tidy-eval-"));
});
afterEach(() => cleanup());

const chat = (user: string, ...records: string[]) => ({
  chat: [{ user, agent: "Готово." }],
  records: records.map((text) => ({ turn: 1, target: "memory", text })),
});
const task = (sessions: unknown[]) => {
  mkdirSync(join(dir, "tasks", "tidy-x"), { recursive: true });
  writeFileSync(
    join(dir, "tasks", "tidy-x", "task.json"),
    JSON.stringify({ id: "tidy-x", category: "tidy", sessions }),
  );
};
const evaluate = async (args: string[], stamp: string) => {
  const io = captureIo();
  const client = fakeModel(() => ({ text: "постоянное" }));
  const code = await evalCommand(["--tasks-dir", "tasks", ...args], {
    io,
    env: {},
    cwd: dir,
    stamp,
    harness: { client, model: "m" },
  });
  return { code, client, out: io.stdout() };
};

describe("eval --tidy (P6-06)", () => {
  beforeEach(() => {
    const checks = [{ type: "memory_count", regex: "Сборка", n: 1 }];
    task([
      chat("Собираем командой task sborka. Напиши памятку.", "Сборка проекта — командой task sborka"),
      { ...chat("Сборка — командой task sborka, поправь памятку.", "Сборка — командой task sborka"), checks },
    ]);
  });

  it("записи прежних чатов лежат в памяти, уборка идёт один раз — после последнего чата", async () => {
    const r = await evaluate(["--tidy"], "T1");
    expect(r.out).toContain("уборка вкл");
    expect(r.code).toBe(0);
    const run = join(dir, "evals", "runs", "T1", "tidy-x");
    const reports = readdirSync(run, { recursive: true }).filter((f) => String(f).endsWith("tidy.json"));
    expect(reports).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(run, String(reports[0])), "utf8")).removed).toMatchObject([
      { text: "Сборка — командой task sborka", why: expect.stringContaining("повтор") },
    ]);
    expect(readdirSync(join(dir, "evals", "results")).some((f) => f.includes("cleaned-"))).toBe(true);
  });

  it("без опции память остаётся какой была, модель не вызывается", async () => {
    const r = await evaluate([], "T2");
    expect(r.code).toBe(1);
    expect(r.client.requests).toHaveLength(0);
    expect(existsSync(join(dir, "evals", "runs", "T2"))).toBe(true);
  });

  it("без памяти убирать нечего", async () => {
    await expect(evaluate(["--tidy", "--no-memory"], "T3")).rejects.toThrow("--tidy");
  });

  it("запись не к тому сообщению — ошибка в самой задаче, а не тихий пропуск", async () => {
    task([{ ...chat("Собираем так."), records: [{ turn: 3, target: "memory", text: "Что-то" }] }]);
    const r = await evaluate([], "T4").catch((e: Error) => ({ out: e.message, code: 1 }));
    expect(r.code).toBe(1);
    expect(r.out).toContain("нет сообщения 3");
  });
});
