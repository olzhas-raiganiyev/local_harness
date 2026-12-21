import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChatRequest } from "@harness/model";
import type { Item } from "@harness/protocol";
import { createToolHost, noSandbox } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import { call, FakeModel, type Reply, waitUntil } from "./__tests__/fakes.js";
import { Runner } from "./runner.js";
import { Snapshots } from "./snapshots.js";
import { SessionStore } from "./store/store.js";
import { EXPLORE_TOOLS, TASK } from "./subagents.js";

const dirs: string[] = [];
const tmp = (p: string) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), p)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const isChild = (r: ChatRequest) => String(r.messages[0]?.content).startsWith("Ты — субагент explore");
const SECRET = "СОДЕРЖИМОЕ-БОЛЬШОГО-ФАЙЛА-".repeat(200);

/** Родитель и субагент — одна FakeModel; ответы по тому, чей запрос (системный промпт). */
function setup(parent: Reply[], child: Reply[], opts: { subagents?: boolean; snapshots?: boolean } = {}) {
  const store = new SessionStore({ path: ":memory:" });
  const ws = tmp("harness-sub-ws-");
  writeFileSync(join(ws, "big.txt"), SECRET);
  let p = 0;
  let c = 0;
  const model = new FakeModel((req) =>
    isChild(req) ? (child[c++] ?? { text: "—" }) : (parent[p++] ?? { text: "ок" }),
  );
  const runner = new Runner({
    store,
    model,
    tools: createToolHost({ sandbox: noSandbox, fileWorker: false }),
    systemPrompt: "SYS",
    subagents: opts.subagents ?? true,
    ...(opts.snapshots ? { snapshots: new Snapshots({ dir: tmp("harness-sub-snap-") }) } : {}),
  });
  runner.start();
  const thread = store.createThread({ cwd: ws, model: "fake" });
  return { store, runner, model, thread, ws };
}

describe("task и субагент explore (P2-08)", () => {
  it("дочерний тред в журнале; родитель получает только отчёт, без содержимого прочитанных файлов", async () => {
    const s = setup(
      [
        {
          toolCalls: [
            call(TASK, { description: "найти секрет", prompt: "Что в big.txt? Верни одну фразу." }),
          ],
        },
        { text: "секрет найден" },
      ],
      [
        { toolCalls: [call("read_file", { path: "big.txt" })] },
        { text: "В big.txt повторяется фраза про большой файл." },
      ],
      { snapshots: true },
    );
    s.runner.submit(s.thread.id, { text: "найди" });
    await s.runner.idle();

    // дочерний тред: ссылка на родителя и вызов task, в общем списке его нет
    const all = s.store.db.prepare("SELECT id FROM threads").all() as Array<{ id: string }>;
    const childId = all.map((r) => r.id).find((id) => id !== s.thread.id) as string;
    const child = s.store.getThread(childId);
    const task = s.store
      .history(s.thread.id)
      .map((h) => h.item)
      .find((x): x is Extract<Item, { type: "toolCall" }> => x.type === "toolCall");
    expect(child?.parent).toEqual({ threadId: s.thread.id, itemId: task?.id });
    expect(s.store.listThreads().map((t) => t.id)).toEqual([s.thread.id]);
    const childItems = s.store.history(childId).map((h) => h.item.type);
    expect(childItems).toEqual(expect.arrayContaining(["userMessage", "toolCall", "agentMessage"]));
    // субагент без снимков (только чтение)
    expect(childItems).not.toContain("snapshot");

    // родитель: отчёт есть, содержимого файла — нет
    expect(task?.status).toBe("completed");
    expect(task?.content).toMatch(
      /^Отчёт субагента explore «найти секрет» \(шагов 2, вызовов 1\):\nВ big\.txt повторяется/,
    );
    expect(task?.metadata).toMatchObject({
      childThreadId: childId,
      status: "completed",
      trace: ["read_file big.txt"],
    });
    const parentReqs = s.model.requests.filter((r) => !isChild(r));
    const last = JSON.stringify(parentReqs.at(-1)?.messages);
    expect(last).toContain("повторяется фраза");
    expect(last).not.toContain("СОДЕРЖИМОЕ-БОЛЬШОГО-ФАЙЛА");
    // а субагент файл действительно читал
    expect(JSON.stringify(s.model.requests.filter(isChild).at(-1)?.messages)).toContain(
      "СОДЕРЖИМОЕ-БОЛЬШОГО-ФАЙЛА",
    );
  });

  it("у субагента только инструменты чтения; task у родителя — только если включён", async () => {
    const s = setup(
      [{ toolCalls: [call(TASK, { description: "x", prompt: "y" })] }, { text: "ок" }],
      [{ text: "отчёт" }],
    );
    s.runner.submit(s.thread.id, { text: "x" });
    await s.runner.idle();
    const childTools = (s.model.requests.find(isChild)?.tools ?? []).map((t) => t.name).sort();
    expect(childTools).toEqual([...EXPLORE_TOOLS].sort());
    expect((s.model.requests[0]?.tools ?? []).map((t) => t.name)).toContain(TASK);

    const off = setup([{ text: "ок" }], [], { subagents: false });
    off.runner.submit(off.thread.id, { text: "x" });
    await off.runner.idle();
    expect((off.model.requests[0]?.tools ?? []).map((t) => t.name)).not.toContain(TASK);
  });

  it("прерывание родителя прерывает субагента", async () => {
    const s = setup(
      [{ toolCalls: [call(TASK, { description: "долго", prompt: "ищи" })] }],
      [{ text: "думаю…", hang: true }],
    );
    const { turnId } = s.runner.submit(s.thread.id, { text: "x" });
    await waitUntil(() => s.model.requests.some(isChild));
    s.runner.interrupt(s.thread.id);
    await s.runner.idle();
    expect(s.store.getTurn(turnId)?.status).toBe("interrupted");
    const childId = (
      s.store.db.prepare("SELECT id FROM threads WHERE parent IS NOT NULL").get() as { id: string }
    ).id;
    expect(s.store.listTurns(childId)[0]?.status).toBe("interrupted");
  });
});
