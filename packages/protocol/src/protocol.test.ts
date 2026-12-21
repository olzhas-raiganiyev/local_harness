import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DurableEvent, ItemDelta } from "./events.js";
import { Item, Thread } from "./items.js";
import { protocolJsonSchema } from "./json-schema.js";
import { RpcMessage, RpcRequest } from "./jsonrpc.js";
import {
  ClientRequests,
  isClientMethod,
  parseClientParams,
  parseClientResult,
  parseNotification,
  ServerRequests,
} from "./methods.js";

const AT = "2026-12-20T10:00:00.000Z";
const base = { threadId: "t1", turnId: "u1", createdAt: AT };
const thread: Thread = {
  id: "t1",
  title: "Демо",
  cwd: "/Users/demo/project",
  model: "qwen/qwen3.8-27b",
  createdAt: AT,
  updatedAt: AT,
  archived: false,
};

/** Сериализация через JSON и обратно не должна ничего терять. */
function roundtrip<T>(schema: { parse: (v: unknown) => T }, value: T): void {
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
}

describe("Item: все типы проходят roundtrip", () => {
  const items: Item[] = [
    { ...base, id: "i1", type: "userMessage", text: "Почини тесты", attachments: ["/Users/demo/a.png"] },
    { ...base, id: "i2", type: "agentMessage", text: "Готово" },
    { ...base, id: "i3", type: "reasoning", text: "думаю" },
    {
      ...base,
      id: "i4",
      type: "toolCall",
      callId: "c1",
      tool: "bash",
      arguments: '{"command":"ls"}',
      status: "completed",
      content: "exit=0\na.txt",
      metadata: { exitCode: 0 },
      repaired: true,
    },
    { ...base, id: "i5", type: "fileChange", path: "/Users/demo/a.py", kind: "modify", diff: "@@ -1 +1 @@" },
    {
      ...base,
      id: "i6",
      type: "approvalRequest",
      requestId: "r1",
      action: { kind: "command", summary: "bash: rm -rf build/", rule: "bash:rm *" },
      decision: "acceptForSession",
    },
    { ...base, id: "i7", type: "compaction", summary: "Цель: …", tokensBefore: 40000, tokensAfter: 9000 },
    {
      ...base,
      id: "i7b",
      type: "compaction",
      kind: "prune",
      keepFrom: "i4",
      summary: "",
      tokensBefore: 10000,
      tokensAfter: 6000,
    },
    {
      ...base,
      id: "i7c",
      type: "compaction",
      kind: "prune",
      pruned: ["i3", "i4"],
      prunedArgs: ["i3"],
      summary: "",
      tokensBefore: 10000,
      tokensAfter: 7000,
    },
    {
      ...base,
      id: "i8",
      type: "instructions",
      kind: "snapshot",
      files: [{ path: "/Users/demo/AGENTS.md", sha256: "a".repeat(64) }],
      text: "# Инструкции проекта",
    },
  ];
  for (const item of items) it(item.type, () => roundtrip(Item, item));
});

describe("Item: невалидное отклоняется", () => {
  it("instructions с неверным SHA-256", () => {
    expect(
      Item.safeParse({
        ...base,
        id: "x",
        type: "instructions",
        kind: "update",
        files: [{ path: "/a", sha256: "xyz" }],
        text: "",
      }).success,
    ).toBe(false);
  });
  it("неизвестный тип", () => {
    expect(Item.safeParse({ ...base, id: "x", type: "videoCall" }).success).toBe(false);
  });
  it("относительный путь в fileChange", () => {
    expect(
      Item.safeParse({ ...base, id: "x", type: "fileChange", path: "a.py", kind: "create" }).success,
    ).toBe(false);
  });
  it("время не ISO", () => {
    expect(
      Item.safeParse({ ...base, createdAt: "вчера", id: "x", type: "agentMessage", text: "" }).success,
    ).toBe(false);
  });
});

describe("события", () => {
  it("durable-событие с seq: roundtrip", () => {
    roundtrip(DurableEvent, { seq: 7, threadId: "t1", at: AT, type: "thread/started", thread });
    roundtrip(DurableEvent, {
      seq: 8,
      threadId: "t1",
      at: AT,
      type: "turn/completed",
      turnId: "u1",
      status: "interrupted",
    });
  });
  it("turn/completed не принимает статус running", () => {
    expect(
      DurableEvent.safeParse({
        seq: 1,
        threadId: "t1",
        at: AT,
        type: "turn/completed",
        turnId: "u1",
        status: "running",
      }).success,
    ).toBe(false);
  });
  it("отрицательный seq отклоняется", () => {
    expect(DurableEvent.safeParse({ seq: -1, threadId: "t1", at: AT, type: "thread/archived" }).success).toBe(
      false,
    );
  });
  it("дельта", () => {
    roundtrip(ItemDelta, { threadId: "t1", turnId: "u1", itemId: "i2", kind: "text", text: "При" });
  });
});

describe("методы клиента", () => {
  it("turn/start: mode по умолчанию queue", () => {
    const r = parseClientParams("turn/start", { threadId: "t1", text: "привет" });
    expect(r).toEqual({ ok: true, value: { threadId: "t1", text: "привет", mode: "queue" } });
  });
  it("thread/start: относительный cwd → понятная ошибка с путём поля", () => {
    const r = parseClientParams("thread/start", { cwd: "project" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/^cwd:/);
  });
  it("thread/archive: лишние поля в результате отклоняются", () => {
    expect(parseClientResult("thread/archive", {}).ok).toBe(true);
    expect(parseClientResult("thread/archive", { extra: 1 }).ok).toBe(false);
  });
  it("thread/events: replay + syncSeq", () => {
    const r = parseClientResult("thread/events", {
      events: [{ seq: 1, threadId: "t1", at: AT, type: "turn/started", turnId: "u1" }],
      syncSeq: 1,
    });
    expect(r.ok).toBe(true);
  });
  it("isClientMethod", () => {
    expect(isClientMethod("thread/start")).toBe(true);
    expect(isClientMethod("toString")).toBe(false);
    expect(isClientMethod("rm/everything")).toBe(false);
  });
  it("у каждого метода есть params и result", () => {
    for (const [m, s] of Object.entries({ ...ClientRequests, ...ServerRequests })) {
      expect(s.params, m).toBeDefined();
      expect(s.result, m).toBeDefined();
    }
  });
});

describe("уведомления и approvals", () => {
  it("thread/event проверяется схемой DurableEvent", () => {
    expect(
      parseNotification("thread/event", { seq: 1, threadId: "t1", at: AT, type: "thread/archived" }).ok,
    ).toBe(true);
    expect(parseNotification("thread/event", { type: "thread/archived" }).ok).toBe(false);
  });
  it("approval/request → решение из четырёх вариантов", () => {
    const { params, result } = ServerRequests["approval/request"];
    expect(
      params.safeParse({
        threadId: "t1",
        turnId: "u1",
        itemId: "i6",
        requestId: "r1",
        action: { kind: "fileWrite", summary: "write /Users/demo/a.py" },
      }).success,
    ).toBe(true);
    for (const d of ["accept", "acceptForSession", "decline", "cancel"]) {
      expect(result.safeParse({ decision: d }).success).toBe(true);
    }
    expect(result.safeParse({ decision: "maybe" }).success).toBe(false);
  });
});

describe("worktree (P2-09, 0.9.0)", () => {
  it("тред в worktree, событие смены состояния, метод thread/worktree", () => {
    const wt = {
      repo: "/r",
      path: "/w/r-1/x",
      branch: "harness/x-1",
      baseBranch: "main",
      baseCommit: "abc",
      subdir: "",
      state: "active",
    };
    expect(Thread.safeParse({ ...thread, worktree: wt }).success).toBe(true);
    expect(Thread.safeParse({ ...thread, worktree: { ...wt, state: "gone" } }).success).toBe(false);
    roundtrip(DurableEvent, {
      seq: 5,
      threadId: "t1",
      at: AT,
      type: "thread/worktreeChanged",
      worktree: { ...wt, state: "merged" },
    });
    expect(ClientRequests["thread/start"].params.safeParse({ cwd: "/r", worktree: true }).success).toBe(true);
    expect(
      ClientRequests["thread/worktree"].params.safeParse({ threadId: "t1", action: "merge" }).success,
    ).toBe(true);
  });
});

describe("субагенты (P2-08, 0.8.0)", () => {
  it("тред субагента ссылается на родителя и вызов task", () => {
    expect(Thread.safeParse({ ...thread, parent: { threadId: "t0", itemId: "i9" } }).success).toBe(true);
    expect(Thread.safeParse({ ...thread, parent: { threadId: "t0" } }).success).toBe(false);
  });
});

describe("режимы и ask_user (P2-07, 0.7.0)", () => {
  it("режим треда, смена режима, вопрос пользователю", () => {
    expect(Thread.safeParse({ ...thread, mode: "plan" }).success).toBe(true);
    expect(Thread.safeParse({ ...thread, mode: "yolo" }).success).toBe(false);
    roundtrip(Item, {
      threadId: "t1",
      turnId: "u1",
      createdAt: AT,
      id: "m1",
      type: "modeSwitch",
      mode: "plan",
      text: "[Режим «план»]",
    });
    roundtrip(DurableEvent, { seq: 3, threadId: "t1", at: AT, type: "thread/modeChanged", mode: "build" });
    expect(ClientRequests["thread/setMode"].params.safeParse({ threadId: "t1", mode: "plan" }).success).toBe(
      true,
    );
    const q = ServerRequests["question/ask"];
    expect(
      q.params.safeParse({
        threadId: "t1",
        turnId: "u1",
        itemId: "i1",
        requestId: "qst_1",
        question: "Какую базу?",
        options: ["SQLite"],
      }).success,
    ).toBe(true);
    expect(q.result.safeParse({ answer: "SQLite" }).success).toBe(true);
    expect(q.result.safeParse({ skipped: true }).success).toBe(true);
  });
});

describe("review (P2-06, 0.6.0)", () => {
  it("элемент revert и методы review/turn, review/revert", () => {
    const b = { threadId: "t1", turnId: "u1", createdAt: AT };
    roundtrip(Item, {
      ...b,
      id: "r1",
      type: "revert",
      scope: "file",
      paths: ["src/a.ts"],
      tree: "a".repeat(40),
      backup: "b".repeat(40),
    });
    const r = ClientRequests["review/turn"].result.safeParse({
      turnId: "u1",
      latest: true,
      files: [
        {
          path: "a.txt",
          status: "modified",
          additions: 1,
          deletions: 1,
          binary: false,
          diff: "@@ -1 +1 @@\n-a\n+b\n",
        },
      ],
    });
    expect(r.success).toBe(true);
    expect(
      ClientRequests["review/revert"].params.safeParse({ threadId: "t1", turnId: "u1", paths: [""] }).success,
    ).toBe(false);
  });
});

describe("снимки и Rewind (P2-05, 0.5.0)", () => {
  const b = { threadId: "t1", turnId: "u1", createdAt: AT };
  it("элемент snapshot: с деревом и с ошибкой; плохой хэш — нет", () => {
    roundtrip(Item, {
      ...b,
      id: "s1",
      type: "snapshot",
      beforeItemId: "i1",
      reason: "turn",
      tree: "a".repeat(40),
    });
    roundtrip(Item, {
      ...b,
      id: "s2",
      type: "snapshot",
      beforeItemId: "i4",
      reason: "tool",
      error: "git не найден",
    });
    expect(
      Item.safeParse({ ...b, id: "s3", type: "snapshot", beforeItemId: "i1", reason: "turn", tree: "xyz" })
        .success,
    ).toBe(false);
  });
  it("событие thread/rewound и метод thread/rewind", () => {
    roundtrip(DurableEvent, {
      seq: 9,
      threadId: "t1",
      at: AT,
      type: "thread/rewound",
      itemId: "i3",
      tree: "b".repeat(40),
    });
    const m = ClientRequests["thread/rewind"];
    expect(m.params.parse({ threadId: "t1", itemId: "i3" })).toEqual({
      threadId: "t1",
      itemId: "i3",
      files: true,
    });
    expect(m.result.safeParse({ filesRestored: true, tree: "b".repeat(40), text: "почини" }).success).toBe(
      true,
    );
  });
});

describe("решение «всегда» (P2-04, 0.4.0)", () => {
  it("acceptAlways — допустимый ответ на approval/request", () => {
    expect(ServerRequests["approval/request"].result.safeParse({ decision: "acceptAlways" }).success).toBe(
      true,
    );
  });
});

describe("JSON-RPC конверт", () => {
  it("запрос, уведомление, ответ, ошибка", () => {
    expect(RpcMessage.safeParse({ jsonrpc: "2.0", id: 1, method: "thread/list", params: {} }).success).toBe(
      true,
    );
    expect(RpcMessage.safeParse({ jsonrpc: "2.0", method: "item/delta", params: {} }).success).toBe(true);
    expect(RpcMessage.safeParse({ jsonrpc: "2.0", id: 1, result: {} }).success).toBe(true);
    expect(
      RpcMessage.safeParse({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse" } }).success,
    ).toBe(true);
  });
  it("версия не 2.0 отклоняется", () => {
    expect(RpcRequest.safeParse({ jsonrpc: "1.0", id: 1, method: "x" }).success).toBe(false);
  });
});

describe("JSON Schema", () => {
  it("закоммиченный schema/protocol.schema.json актуален (иначе: pnpm --filter @harness/protocol schema)", () => {
    const committed = JSON.parse(
      readFileSync(new URL("../schema/protocol.schema.json", import.meta.url), "utf8"),
    );
    expect(committed).toEqual(protocolJsonSchema());
  });
  it("все $ref указывают на существующие определения", () => {
    const s = protocolJsonSchema() as { $defs: Record<string, unknown> };
    const refs = [...JSON.stringify(s).matchAll(/"#\/\$defs\/([A-Za-z]+)"/g)].map((m) => m[1]);
    const missing = refs.filter((r) => !(r && r in s.$defs));
    expect(missing).toEqual([]);
  });
});
