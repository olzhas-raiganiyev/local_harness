import type { DurableEvent, Item, Thread } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { duration, groupThreads, modelName, plural, threadTitle, titleFrom, when } from "./format.js";
import { applyAsks, applyEvent, emptyView, type ThreadView } from "./state.js";
import { describeStep, planSteps } from "./steps.js";
import { buildTimeline, changedTurn, diffPreview, toolCount } from "./timeline.js";

const START = Date.parse("2026-12-20T10:00:00.000Z");
const sec = (s: number) => new Date(START + s * 1000).toISOString();
const thread = (over: Partial<Thread> = {}): Thread => ({
  id: "thr",
  title: "t",
  cwd: "/Users/me/Кофейни",
  model: "m",
  createdAt: sec(0),
  updatedAt: sec(0),
  archived: false,
  ...over,
});

/** Собирает ленту из событий: каждый элемент начат и закончен в заданные секунды. */
function feed() {
  let seq = 0;
  let v: ThreadView = emptyView(thread());
  const ev = (s: number, e: Record<string, unknown>) => {
    v = applyEvent(v, { seq: ++seq, threadId: "thr", at: sec(s), ...e } as DurableEvent);
  };
  return {
    ev,
    item(from: number, to: number | null, item: Record<string, unknown>) {
      const full = { threadId: "thr", turnId: "u1", createdAt: sec(from), ...item } as Item;
      ev(from, { type: "item/started", item: full });
      if (to !== null) ev(to, { type: "item/completed", item: full });
    },
    view: () => v,
    types: () => buildTimeline(v).map((b) => b.type),
  };
}
const tool = (id: string, name: string, args: object = {}, over: object = {}) => ({
  id,
  type: "toolCall",
  callId: id,
  tool: name,
  arguments: JSON.stringify(args),
  status: "completed",
  ...over,
});

describe("лента", () => {
  it("пропавшие файлы стоят перед изменениями хода и исчезают после отката", () => {
    const f = feed();
    const lost = { count: 1, files: [{ path: "a.txt", kind: "deleted" }] };
    f.ev(0, { type: "turn/started", turnId: "u1" });
    f.item(0, 0, { id: "m", type: "userMessage", text: "Разложи" });
    f.item(1, 1, { id: "s", type: "snapshot", beforeItemId: "t1", reason: "tool", tree: "x" });
    f.item(1, 2, tool("t1", "bash", { command: "mv a.txt docs" }, { metadata: { lost } }));
    f.item(3, 4, { id: "a1", type: "agentMessage", text: "Готово" });
    f.ev(4, { type: "turn/completed", turnId: "u1", status: "completed" });
    expect(f.types().slice(-3)).toEqual(["text", "lost", "changes"]);
    f.item(5, 5, { id: "r", type: "revert", scope: "turn", paths: ["a.txt"], tree: "x", backup: "y" });
    expect(f.types()).not.toContain("lost");
  });

  it("идущий ход: текст и шаги на виду; законченный — свёрнут до ответа, ожидание человека не в счёт", () => {
    const f = feed();
    f.ev(0, { type: "turn/started", turnId: "u1" });
    f.item(0, 0, { id: "m", type: "userMessage", text: "Собери отчёт" });
    f.item(1, 2, { id: "a1", type: "agentMessage", text: "Сначала прочитаю" });
    f.item(2, 5, tool("t1", "read_file", { path: "a.csv" }));
    f.item(5, 65, {
      id: "ap",
      type: "approvalRequest",
      requestId: "r",
      itemId: "t2",
      action: { kind: "command", summary: "bash: ls" },
      decision: "accept",
    });
    f.item(5, 70, tool("t2", "bash", { command: "ls" }));
    f.item(70, 70, { id: "s", type: "snapshot", reason: "tool", beforeItemId: "t2", tree: "a".repeat(40) });
    expect(f.types()).toEqual(["user", "text", "work"]);

    f.item(70, 72, { id: "a2", type: "agentMessage", text: "Готово" });
    f.ev(72, { type: "turn/completed", turnId: "u1", status: "completed" });
    const blocks = buildTimeline(f.view());
    expect(blocks.map((b) => b.type)).toEqual(["user", "work", "text", "changes"]);
    const work = blocks[1];
    if (work?.type !== "work") throw new Error("нет работы");
    expect(work.live).toBe(false);
    expect(toolCount(work.entries)).toBe(2);
    expect(work.ms).toBe(10_000); // 70 секунд минус минута ожидания
    expect(changedTurn(blocks)).toBe("u1");
  });

  it("план — одна карточка с последним состоянием, после хода уходит в шаги", () => {
    const f = feed();
    const todos = (status: string) => ({ metadata: { todos: [{ content: "Собрать", status }] } });
    f.ev(0, { type: "turn/started", turnId: "u1" });
    f.item(0, 1, tool("p1", "todo", {}, todos("in_progress")));
    f.item(1, 2, tool("t", "read_file", { path: "a" }));
    f.item(2, 3, tool("p2", "todo", {}, todos("completed")));
    const plans = buildTimeline(f.view()).filter((b) => b.type === "plan");
    expect(plans).toHaveLength(1);
    expect(plans[0]?.type === "plan" && planSteps(plans[0].item)).toEqual([
      { content: "Собрать", status: "completed" },
    ]);
    f.ev(4, { type: "turn/completed", turnId: "u1", status: "interrupted" });
    expect(f.types()).toEqual(["work", "stopped"]);
  });

  it("ошибка хода видна, даже если модель ничего не успела; сообщение в очереди — тоже", () => {
    const f = feed();
    f.ev(0, { type: "turn/queued", turnId: "u1", mode: "queue", text: "Первое" });
    f.ev(0, { type: "turn/queued", turnId: "u2", mode: "queue", text: "Второе" });
    f.ev(1, { type: "turn/completed", turnId: "u1", status: "failed", error: "нет модели" });
    expect(buildTimeline(f.view())).toEqual([
      { type: "failed", id: "u1", error: "нет модели" },
      { type: "queued", id: "u2", text: "Второе" },
    ]);
  });

  it("предпросмотр правки: без заголовков файла, не длиннее шести строк", () => {
    const diff = "--- a/x\n+++ b/x\n@@ -1 +1 @@\n контекст\n-было\n+стало";
    expect(diffPreview(diff)).toEqual(["-было", "+стало"]);
    expect(diffPreview("+1\n+2\n+3\n+4\n+5\n+6\n+7")).toHaveLength(6);
  });
});

describe("шаги словами", () => {
  const step = (name: string, args: object, over: object = {}) => {
    const s = describeStep({
      threadId: "thr",
      turnId: "u1",
      createdAt: sec(0),
      ...tool("x", name, args, over),
    } as never);
    return [s.verb, s.target, s.note].filter(Boolean).join(" · ");
  };
  it("глагол по состоянию, имя файла вместо пути, итог", () => {
    expect(step("read_file", { path: "/a/б/Цены.csv" }, { metadata: { lines: 46 } })).toBe(
      "Прочитал · Цены.csv · 46 строк",
    );
    expect(step("read_file", { path: "/a/x" }, { status: "running" })).toBe("Читает · x");
    expect(step("edit_file", { path: "x" }, { status: "failed" })).toBe("Не удалось изменить · x");
    expect(step("write_file", { path: "x" }, { metadata: { created: true } })).toBe("Создал · x");
    expect(step("grep", { pattern: "menu" }, { metadata: { matches: 0 } })).toBe(
      "Искал · «menu» · ничего не найдено",
    );
    expect(step("mystery", {})).toBe("Вызвал · mystery");
  });
  it("недописанные аргументы не ломают строку", () => {
    expect(describeStep({ tool: "bash", arguments: '{"comm', status: "pending" } as never).target).toBe("");
  });
});

describe("подписи", () => {
  it("числа, время, модель", () => {
    expect([1, 2, 5, 11, 21, 104].map((n) => plural(n, "шаг", "шага", "шагов"))).toEqual([
      "1 шаг",
      "2 шага",
      "5 шагов",
      "11 шагов",
      "21 шаг",
      "104 шага",
    ]);
    expect([400, 59_000, 72_000, 120_000, 7_500_000].map(duration)).toEqual([
      "1 с",
      "59 с",
      "1 мин 12 с",
      "2 мин",
      "2 ч 5 мин",
    ]);
    const now = new Date(2026, 11, 24, 9);
    expect(when(new Date(2026, 11, 23, 23).toISOString(), now)).toBe("вчера");
    expect(when(new Date(2026, 11, 19).toISOString(), now)).toMatch(/^19 дек/);
    expect(modelName("qwen/qwen3.8-27b")).toBe("Qwen3.8 27B");
  });
  it("старый тред назван по папке — показываем первое сообщение; worktree относится к своей папке", () => {
    const old = thread({ title: "Кофейни" });
    expect(threadTitle(old, { status: "idle", preview: "Собери отчёт" })).toBe("Собери отчёт");
    expect(threadTitle(old)).toBe("Кофейни");
    expect(threadTitle(thread({ title: "Свой" }), { status: "idle", preview: "x" })).toBe("Свой");
    const wt = {
      repo: "/Users/me/Кофейни",
      path: "/h/w",
      branch: "b",
      baseBranch: null,
      subdir: "",
      baseCommit: "a".repeat(40),
      state: "active" as const,
    };
    const groups = groupThreads([
      thread({ id: "1" }),
      thread({ id: "2", cwd: "/Users/me/Диплом" }),
      thread({ id: "3", cwd: "/h/w", worktree: wt }),
    ]);
    expect(groups.map((g) => [g.name, g.threads.map((t) => t.id)])).toEqual([
      ["Кофейни", ["1", "3"]],
      ["Диплом", ["2"]],
    ]);
    expect(titleFrom(`${"слово ".repeat(20)}`)).toMatch(/^слово.*слово…$/);
  });
});

it("запрос, пришедший до replay, остаётся; уже решённый — нет (BUG-032)", () => {
  const ask = (requestId: string) => ({
    approval: {
      threadId: "thr",
      turnId: "u1",
      itemId: "i",
      requestId,
      action: { kind: "command", summary: "" },
    },
  });
  const resolved = { type: "approval/resolved", requestId: "r2" } as DurableEvent;
  const v = applyAsks(emptyView(thread()), [ask("r1"), ask("r2")] as never, [resolved]);
  expect(Object.keys(v.approvals)).toEqual(["r1"]);
});

it("запись в память после хода стоит под свёрнутой работой и не рвёт её", () => {
  const f = feed();
  f.item(0, 1, tool("t1", "bash", { command: "ls" }));
  f.item(1, 2, tool("m1", "memory", { action: "add", text: "x" }, { metadata: { memoryChange: 1 } }));
  f.item(2, 3, tool("t2", "bash", { command: "ls" }));
  f.ev(3, { type: "turn/completed", turnId: "u1", status: "completed" });
  expect(f.types()).toEqual(["work", "memory"]);
});

describe("интернет (P5-03)", () => {
  it("шаги названы словами, адрес — коротко; пока страница не открыта — из запроса", () => {
    const step = (name: string, args: object, over: object = {}) => {
      const s = describeStep(tool("t", name, args, over) as never);
      return [s.verb, s.target, s.note].filter(Boolean).join(" · ");
    };
    expect(step("web_search", { query: "кофе" }, { metadata: { count: 3 } })).toBe(
      "Искал в интернете · «кофе» · найдено 3",
    );
    expect(step("web_fetch", { url: "a.test" }, { status: "running" })).toBe("Читает страницу · a.test");
    const metadata = { url: "https://www.a.test/%D0%BA/?x=1" };
    expect(step("web_fetch", { url: "a.test/k" }, { metadata })).toBe("Прочитал страницу · a.test/к");
    expect(step("web_fetch", { url: "https://a.test/" }, { status: "failed" })).toBe(
      "Не удалось прочитать страницу · a.test",
    );
  });

  it("переключение меняет тред и видно в ленте", () => {
    const f = feed();
    f.ev(0, { type: "thread/webChanged", on: true });
    expect(f.view().thread.web).toBe(true);
    f.item(1, 1, { id: "w", type: "webSwitch", on: true, text: "[Служебно]" });
    expect(f.types()).toEqual(["note"]);
  });
});
