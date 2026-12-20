import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApprovalDecision, Item } from "@harness/protocol";
import { createToolHost, loadRules, noSandbox } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply } from "./__tests__/fakes.js";
import { Runner } from "./runner.js";
import { SessionStore } from "./store/store.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** Runner с настоящим хостом инструментов и правилами из файлов (P2-04). */
function setup(home: string, script: Reply[], decide: () => ApprovalDecision) {
  const store = new SessionStore({ path: ":memory:" });
  const tools = createToolHost({
    sandbox: noSandbox,
    fileWorker: false,
    permissions: (cwd) => loadRules(cwd, { home, mode: "ask-bash" }),
    permissionHome: home,
  });
  let asked = 0;
  const runner = new Runner({
    store,
    model: new FakeModel(script),
    tools,
    systemPrompt: "SYS",
    requestApproval: async () => {
      asked++;
      return decide();
    },
  });
  runner.start();
  return {
    store,
    runner,
    asked: () => asked,
    calls: (threadId: string) =>
      store
        .history(threadId)
        .map((h) => h.item)
        .filter((i): i is Extract<Item, { type: "toolCall" }> => i.type === "toolCall"),
  };
}

describe("Runner + правила allow/ask/deny (P2-04)", () => {
  it("deny — вызов не исполняется, модель получает причину; карточки нет", async () => {
    const home = tmp("harness-home-");
    const ws = tmp("harness-ws-");
    const s = setup(
      home,
      [
        { toolCalls: [call("write_file", { path: join(ws, ".harness", "config.json"), content: "{}" })] },
        { text: "ок" },
      ],
      () => "accept",
    );
    const thread = s.store.createThread({ cwd: ws, model: "fake" });
    s.runner.submit(thread.id, { text: "x" });
    await s.runner.idle();
    const [c] = s.calls(thread.id);
    expect(c?.status).toBe("failed");
    expect(c?.content).toMatch(/Запрещено правилами.*защита/);
    expect(existsSync(join(ws, ".harness"))).toBe(false);
    expect(s.asked()).toBe(0);
  });

  it("ask → «всегда для папки»: правило на диске, в новой сессии не спрашивает", async () => {
    const home = tmp("harness-home-");
    const ws = tmp("harness-ws-");
    const script = (): Reply[] => [{ toolCalls: [call("bash", { command: "echo привет" })] }, { text: "ок" }];

    const a = setup(home, script(), () => "acceptAlways");
    const t1 = a.store.createThread({ cwd: ws, model: "fake" });
    a.runner.submit(t1.id, { text: "x" });
    await a.runner.idle();
    expect(a.asked()).toBe(1);
    expect(a.calls(t1.id)[0]?.content).toContain("привет");
    const cfg = JSON.parse(readFileSync(join(home, "config.json"), "utf8"));
    expect(cfg.projects[ws].permission.bash).toEqual({ "echo *": "allow" });

    // новый процесс/сессия: память runner пуста, правило — из файла
    const b = setup(home, script(), () => "decline");
    const t2 = b.store.createThread({ cwd: ws, model: "fake" });
    b.runner.submit(t2.id, { text: "x" });
    await b.runner.idle();
    expect(b.asked()).toBe(0);
    expect(b.calls(t2.id)[0]?.status).toBe("completed");

    // другая папка — снова спрашивает
    const ws2 = tmp("harness-ws-");
    const c = setup(home, script(), () => "decline");
    const t3 = c.store.createThread({ cwd: ws2, model: "fake" });
    c.runner.submit(t3.id, { text: "x" });
    await c.runner.idle();
    expect(c.asked()).toBe(1);
    expect(c.calls(t3.id)[0]?.status).toBe("failed");
  });

  it("accept — один раз: правило не сохраняется", async () => {
    const home = tmp("harness-home-");
    const ws = tmp("harness-ws-");
    const s = setup(
      home,
      [{ toolCalls: [call("bash", { command: "echo 1" })] }, { text: "ок" }],
      () => "accept",
    );
    const t = s.store.createThread({ cwd: ws, model: "fake" });
    s.runner.submit(t.id, { text: "x" });
    await s.runner.idle();
    expect(s.calls(t.id)[0]?.status).toBe("completed");
    expect(existsSync(join(home, "config.json"))).toBe(false);
  });
});
