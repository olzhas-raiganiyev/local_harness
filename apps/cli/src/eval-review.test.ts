import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, fakeModel, tempDir } from "./__tests__/fake.js";
import { evalCommand } from "./eval.js";

let dir: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir, cleanup } = tempDir("harness-review-"));
});
afterEach(() => cleanup());

const task = (id: string, category: string, sessions: unknown[]) => {
  mkdirSync(join(dir, "tasks", id), { recursive: true });
  writeFileSync(join(dir, "tasks", id, "task.json"), JSON.stringify({ id, category, sessions }));
};
/** Разбор просит JSON с фактами, обычный ход — нет. */
const model = () =>
  fakeModel((req) =>
    JSON.stringify(req.messages).includes("Рыскулова") && !req.tools?.length
      ? {
          text: '{"messages":[{"n":1,"facts":[{"about":"memory","text":"Склад на Рыскулова 57"}]}],"skill":null}',
        }
      : { text: "готово" },
  );
const evaluate = async (args: string[], stamp: string, client = model()) => {
  const io = captureIo();
  const code = await evalCommand(["--tasks-dir", "tasks", ...args], {
    io,
    env: {},
    cwd: dir,
    stamp,
    harness: { client, model: "m" },
  });
  return { code, client, out: io.stdout() };
};
const learned = (stamp: string, id: string, n: string) =>
  join(dir, "evals", "runs", stamp, id, n, "learn.json");

describe("eval --learn (P6-05)", () => {
  it("готовый чат разбирается до проверки памяти, отчёт лежит рядом с трейсом", async () => {
    task("truth-x", "truth", [
      {
        chat: [{ user: "Склад на Рыскулова 57.", agent: "Понял." }],
        checks: [{ type: "memory_count", regex: "Рыскулова 57", n: 1 }],
      },
    ]);
    const r = await evaluate(["--learn"], "L1");
    expect(r.code).toBe(0);
    expect(r.out).toContain("разбор чатов вкл");
    const [n = ""] = readdirSync(join(dir, "evals", "runs", "L1", "truth-x")).filter((f) =>
      existsSync(learned("L1", "truth-x", f)),
    );
    expect(JSON.parse(readFileSync(learned("L1", "truth-x", n), "utf8")).saved).toMatchObject([
      { text: "Склад на Рыскулова 57" },
    ]);
    expect(readdirSync(join(dir, "evals", "results")).some((f) => f.includes("review-"))).toBe(true);
    // без опции модель не вызывается вовсе
    expect((await evaluate([], "L2")).client.requests).toHaveLength(0);
  });

  it("второй чат начинается с тем, что записано из первого; последний не разбирается", async () => {
    task("repeat-x", "repeat", [
      { prompt: "Склад на Рыскулова 57. Запиши адрес в файл.", checks: [] },
      { prompt: "Где склад?", checks: [] },
    ]);
    const r = await evaluate(["--learn"], "L3");
    const seen = r.client.requests.map((q) => JSON.stringify(q.messages));
    expect(seen).toHaveLength(3);
    expect(seen[2]).toContain("Где склад?");
    expect(seen[2]).toContain("Склад на Рыскулова 57");
  });

  it("с эталонной памятью и без памяти не сочетается", async () => {
    task("repeat-x", "repeat", [
      { prompt: "раз", checks: [] },
      { prompt: "два", checks: [] },
    ]);
    await expect(evaluate(["--learn", "--no-memory"], "L4")).rejects.toThrow(/не сочетается/);
    await expect(evaluate(["--learn", "--ideal-memory"], "L5")).rejects.toThrow(/не сочетается/);
  });
});
