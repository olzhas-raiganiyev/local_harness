import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createToolHost } from "@harness/tools";
import { afterAll, describe, expect, it } from "vitest";
import { call, FakeModel } from "./__tests__/fakes.js";
import { Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";
import type { ToolHost } from "./tool-host.js";

const dir = mkdtempSync(join(tmpdir(), "harness-contract-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("Runner + настоящие инструменты @harness/tools", () => {
  it("хост из tools подходит под ToolHost ядра; правки становятся fileChange-элементами", async () => {
    writeFileSync(join(dir, "calc.py"), "def add(a, b):\n    return a - b\n");
    const tools: ToolHost = createToolHost();
    const model = new FakeModel([
      { toolCalls: [call("read_file", { path: join(dir, "calc.py") }, "c1")] },
      {
        toolCalls: [
          call("edit_file", { path: join(dir, "calc.py"), old_text: "a - b", new_text: "a + b" }, "c2"),
          call(
            "write_file",
            { path: join(dir, "test_calc.py"), content: "from calc import add\nassert add(2, 3) == 5\n" },
            "c3",
          ),
        ],
      },
      { toolCalls: [call("bash", { command: "python3 test_calc.py && echo PASS" }, "c4")] },
      { text: "Исправил: add теперь складывает." },
    ]);
    const store = new SessionStore({ path: ":memory:" });
    const runner = new Runner({ store, model, tools, systemPrompt: "SYS" });
    runner.start();
    const thread = store.createThread({ cwd: dir, model: "fake" });
    const { turnId } = runner.submit(thread.id, { text: "почини add" });
    await runner.idle();

    expect(store.getTurn(turnId)?.status).toBe("completed");
    expect(readFileSync(join(dir, "calc.py"), "utf8")).toContain("a + b");
    const items = store.history(thread.id).map((h) => h.item);
    const changes = items.filter((i) => i.type === "fileChange");
    expect(changes.map((c) => (c.type === "fileChange" ? c.kind : ""))).toEqual(["modify", "create"]);
    const bash = items.find((i) => i.type === "toolCall" && i.tool === "bash");
    expect(bash).toMatchObject({ status: "completed" });
    expect(bash?.type === "toolCall" && bash.content).toMatch(/^exit=0\nPASS/);
    // модель видела номер строки в read_file
    expect(model.requests[1]?.messages.at(-1)).toMatchObject({
      role: "tool",
      content: expect.stringContaining("2\t    return a - b"),
    });
  });
});
