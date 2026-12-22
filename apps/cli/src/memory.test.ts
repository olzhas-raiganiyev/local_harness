import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { MemoryStore, SessionStore } from "@harness/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { captureIo, tempDir } from "./__tests__/fake.js";
import { UsageError } from "./config.js";
import { memoryCommand } from "./memory.js";

let home: string;
let cleanup: () => void;
beforeEach(() => {
  ({ dir: home, cleanup } = tempDir("harness-memcli-"));
});
afterEach(() => cleanup());

const run = async (...argv: string[]) => {
  const io = captureIo();
  const code = await memoryCommand(argv, { io, env: { HARNESS_HOME: home } });
  return { code, out: io.stdout() };
};

describe("harness memory", () => {
  it("показ, журнал и откат", async () => {
    const store = new SessionStore({ path: join(home, "state.db") });
    const m = new MemoryStore({ dir: join(home, "memory") }, store);
    m.apply({ action: "add", target: "user", text: "Команда Альфа" });
    m.apply({ action: "replace", target: "user", old_text: "Альфа", text: "Команда Бета" });
    store.close();
    expect((await run()).out).toContain("- Команда Бета");
    const log = (await run("log")).out;
    expect(log).toMatch(/2 .*USER\.md {2}заменено «Команда Альфа» → «Команда Бета»[\s\S]*1 .*добавлено/);
    expect(await run("revert", "1")).toMatchObject({ code: 0, out: expect.stringContaining("USER.md") });
    expect(readFileSync(join(home, "memory", "USER.md"), "utf8")).toBe("- Команда Альфа\n");
    expect((await run("log")).out).toContain("откат к правке 1");
    expect((await run("revert", "77")).code).toBe(1);
  });

  it("без базы ничего не создаёт; неверные аргументы — подсказка", async () => {
    expect((await run("log")).out).toContain("пуст");
    expect((await run()).out).toContain("(пусто)");
    expect(existsSync(join(home, "state.db"))).toBe(false);
    for (const a of [["revert"], ["revert", "x"], ["нет"], ["log", "5"]])
      await expect(run(...a)).rejects.toBeInstanceOf(UsageError);
  });
});
