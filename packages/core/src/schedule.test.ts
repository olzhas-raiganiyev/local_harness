import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ModelError } from "@harness/model";
import { type LogEntry, logTitle, RpcClient, type Schedule, type ScheduleNotice } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import { call, deferred, FakeModel, makeTools, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { approvalPolicy, openHarness } from "./harness.js";
import { Journal } from "./journal.js";
import type { Models } from "./models.js";
import { NUDGE_TEXT } from "./nudges.js";
import { Runner } from "./runner.js";
import { nextAfter, plainStart, Scheduler, type SchedulerOptions } from "./schedule.js";
import { BrowserBroker } from "./server/browser-broker.js";
import { startDaemon } from "./server/daemon.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";
import { SessionStore } from "./store/store.js";

const dir = mkdtempSync(join(tmpdir(), "harness-schedule-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
/** 2026 год, время местное: 5 января — понедельник. */
const at = (day: number, h: number, m = 0) => new Date(2026, 0, day, h, m);
const task = (more: object = {}) => ({
  title: "Цены",
  text: "Проверь цены",
  cwd: dir,
  web: false,
  time: "09:00",
  days: EVERY_DAY,
  ...more,
});

function setup(
  script: ConstructorParameters<typeof FakeModel>[0] = [{ text: "Готово" }],
  more: Partial<SchedulerOptions> = {},
  clock = { now: at(5, 8) },
) {
  const store = new SessionStore({ path: ":memory:", now: () => clock.now });
  const model = new FakeModel(script);
  const runner = new Runner({ store, model, tools: makeTools({}), systemPrompt: "SYS" });
  runner.start();
  const state = { waiting: new Map<string, string>(), app: true };
  const s = new Scheduler({
    store,
    runner,
    model: () => "fake",
    appOpen: () => state.app,
    waiting: (id) => state.waiting.get(id),
    now: () => clock.now,
    ...more,
  });
  const notices: ScheduleNotice[] = [];
  s.onNotice((n) => notices.push(n));
  s.start();
  const look = async (when?: Date) => {
    if (when) clock.now = when;
    await s.check();
  };
  /** Часы идут, а не прыгают: Mac не спал. */
  const pass = async (until: Date) => {
    while (clock.now < until) await look(new Date(Math.min(clock.now.getTime() + 60_000, until.getTime())));
  };
  const runs = (id: string) => s.list().find((x) => x.id === id)?.runs ?? [];
  return { store, runner, model, s, clock, state, notices, look, pass, runs };
}

describe("когда запускать", () => {
  it("ближайший выбранный день недели, и только позже", () => {
    expect(nextAfter(at(5, 8), "09:00", EVERY_DAY)).toEqual(at(5, 9));
    expect(nextAfter(at(5, 9), "09:00", EVERY_DAY)).toEqual(at(6, 9));
    // пятница, вечер, задача по будням — понедельник
    expect(nextAfter(at(9, 20), "09:00", [1, 2, 3, 4, 5])).toEqual(at(12, 9));
    // единственный день: сегодня уже прошло — через неделю; 7 — воскресенье
    expect(nextAfter(at(5, 10), "09:00", [1])).toEqual(at(12, 9));
    expect(nextAfter(at(5, 10), "23:59", [7])).toEqual(at(11, 23, 59));
    expect(nextAfter(at(5, 10), "09:00", [])).toBeUndefined();
  });

  it("в свой час — новый чат с задачей, второй раз в тот же день — нет", async () => {
    const t = setup();
    const { id } = t.s.save(task({ web: true, effort: "high" }));
    await t.pass(at(5, 8, 59));
    expect(t.runs(id)).toEqual([]);
    await t.pass(at(5, 9));
    await t.runner.idle();
    await t.pass(at(5, 12));
    const [run, ...rest] = t.runs(id);
    expect(rest).toEqual([]);
    expect(run).toMatchObject({ status: "done", unseen: true });
    expect(t.store.getThread(run?.threadId ?? "")).toMatchObject({
      title: "Цены",
      cwd: dir,
      web: true,
      effort: "high",
      schedule: id,
    });
    expect(t.s.list()[0]?.nextAt).toBe(at(6, 9).toISOString());
    // следующий день — свой чат, прежний разговор модель не видит
    await t.pass(at(6, 9));
    await t.runner.idle();
    expect(t.runs(id)).toHaveLength(2);
    expect(t.model.requests[1]?.messages.filter((m) => m.content === "Проверь цены")).toHaveLength(1);
  });

  it("Mac спал три дня: после пробуждения — один запуск, и не сразу", async () => {
    const t = setup();
    const { id } = t.s.save(task());
    await t.look();
    await t.look(at(8, 14));
    expect(t.runs(id)).toHaveLength(0); // сеть ещё не поднялась
    await t.pass(at(8, 14, 2));
    await t.runner.idle();
    await t.pass(at(8, 16));
    expect(t.runs(id)).toHaveLength(1);
    expect(t.s.list()[0]?.nextAt).toBe(at(9, 9).toISOString());
  });

  it("агент был выключен в час запуска: задача идёт сразу после включения, один раз", async () => {
    const path = join(dir, "restart.db");
    const clock = { now: at(5, 8) };
    const before = new SessionStore({ path, now: () => clock.now });
    before.saveSchedule(task());
    before.close();
    clock.now = at(7, 15);
    for (const runs of [1, 1]) {
      const store = new SessionStore({ path, now: () => clock.now });
      const runner = new Runner({
        store,
        model: new FakeModel([{ text: "ок" }]),
        tools: makeTools({}),
        systemPrompt: "SYS",
      });
      const s = new Scheduler({
        store,
        runner,
        model: () => "fake",
        appOpen: () => false,
        waiting: () => undefined,
        now: () => clock.now,
      });
      s.start();
      await s.check();
      await runner.idle();
      s.stop();
      expect(s.list()[0]?.runs).toHaveLength(runs);
      store.close();
    }
  });

  it("выключенная не запускается, включённая заново пропущенное не догоняет", async () => {
    const t = setup();
    const { id } = t.s.save(task());
    expect(t.s.setEnabled(id, false).nextAt).toBeUndefined();
    await t.pass(at(5, 10));
    t.s.setEnabled(id, true);
    await t.pass(at(5, 11));
    expect(t.runs(id)).toEqual([]);
  });

  it("правка текста не отменяет задержанный запуск, новое время — отменяет", async () => {
    const t = setup();
    t.state.app = false;
    const { id } = t.s.save(task({ web: true }));
    await t.pass(at(5, 9, 30));
    expect(t.s.list()[0]?.held?.reason).toBe("app");
    t.s.save(task({ web: true, text: "Проверь цены и скидки" }), id);
    await t.look();
    expect(t.s.list()[0]?.held?.reason).toBe("app");
    expect(t.s.save(task({ web: true, time: "08:30" }), id).nextAt).toBe(at(6, 8, 30).toISOString());
    t.state.app = true;
    await t.pass(at(5, 12));
    expect(t.runs(id)).toEqual([]);
  });

  it("часы перевели назад: задача не молчит до прежнего времени", async () => {
    const t = setup(undefined, undefined, { now: at(20, 12) });
    const { id } = t.s.save(task());
    await t.look(at(5, 8));
    await t.pass(at(5, 9, 5));
    await t.runner.idle();
    expect(t.runs(id)).toHaveLength(1);
  });
});

describe("когда запускать нельзя", () => {
  it("приложение закрыто: задача с сайтами ждёт его, обычная — нет", async () => {
    const t = setup();
    t.state.app = false;
    const web = t.s.save(task({ web: true }));
    const plain = t.s.save(task({ title: "Отчёт" }));
    await t.pass(at(5, 9, 5));
    await t.runner.idle();
    expect(t.runs(web.id)).toEqual([]);
    expect(t.runs(plain.id)).toHaveLength(1);
    t.state.app = true;
    await t.look();
    expect(t.runs(web.id)).toHaveLength(1);
    expect(t.s.list()[0]?.held).toBeUndefined();
  });

  it("модель не загружена: говорит об этом один раз и начинает, когда она появится", async () => {
    let loaded = false;
    const models = {
      switching: false,
      onChange: () => () => {},
      resolve: async () => {
        if (!loaded) throw new Error("В LM Studio не загружена ни одна модель.");
      },
    } as unknown as Models;
    const t = setup(undefined, { models });
    const { id } = t.s.save(task());
    await t.pass(at(5, 9, 30));
    expect(t.s.list()[0]?.held).toEqual({
      reason: "model",
      text: "В LM Studio не загружена ни одна модель.",
    });
    expect(t.notices).toEqual([
      { scheduleId: id, title: "Цены", kind: "held", text: "В LM Studio не загружена ни одна модель." },
    ]);
    await expect(t.s.run(id)).rejects.toThrow("ни одна модель");
    loaded = true;
    await t.look();
    await t.runner.idle();
    expect(t.runs(id)).toHaveLength(1);
  });

  it("одновременно работает один: задачи идут по очереди, занятый чат человека — тоже очередь", async () => {
    const gate = deferred();
    const t = setup((_r, i) => ({ text: "ок", ...(i === 0 ? { waitFor: gate.promise } : {}) }));
    const mine = t.store.createThread({ cwd: dir, model: "fake" });
    t.runner.submit(mine.id, { text: "Мой вопрос" });
    const a = t.s.save(task({ title: "А" }));
    const b = t.s.save(task({ title: "Б", time: "08:50" }));
    await t.pass(at(5, 9, 5));
    expect(t.s.list().map((s) => s.held?.reason)).toEqual(["busy", "busy"]);
    expect(t.notices).toEqual([]);
    gate.resolve();
    await t.runner.idle();
    await waitUntil(() => t.runs(a.id)[0]?.status === "done");
    // чья очередь раньше, та и первая
    expect((t.runs(b.id)[0]?.at ?? "") <= (t.runs(a.id)[0]?.at ?? "")).toBe(true);
    const order = t.store.listThreads().filter((x) => x.schedule);
    expect(order.map((x) => x.title).sort()).toEqual(["А", "Б"]);
    expect(t.model.requests).toHaveLength(3);
  });

  it("прошлый запуск ждёт человека: новый не копится, остальные задачи идут", async () => {
    const gate = deferred();
    const t = setup((_r, i) => ({ text: "ок", ...(i === 0 ? { waitFor: gate.promise } : {}) }));
    const a = t.s.save(task());
    const { threadId } = await t.s.run(a.id);
    await waitUntil(() => t.model.requests.length === 1);
    t.state.waiting.set(threadId, "Ждёт твоего разрешения: нажать «Купить»");
    t.s.runChanged(threadId);
    const b = t.s.save(task({ title: "Отчёт" }));
    await t.pass(at(5, 9, 5));
    await waitUntil(() => t.runs(b.id)[0]?.status === "done");
    expect(t.runs(a.id).map((r) => r.status)).toEqual(["waiting"]);
    expect(t.s.list()[0]?.held?.reason).toBe("previous");
    await expect(t.s.run(a.id)).rejects.toThrow("он ждёт тебя");
    t.state.waiting.clear();
    gate.resolve();
    await waitUntil(() => t.runs(a.id).length === 2);
  });

  it("папки больше нет", async () => {
    const t = setup();
    expect(() => t.s.save(task({ cwd: join(dir, "нет") }))).toThrow("Папка не найдена");
    const gone = mkdtempSync(join(dir, "gone-"));
    const { id } = t.s.save(task({ cwd: gone }));
    rmSync(gone, { recursive: true });
    await t.pass(at(5, 9, 5));
    expect(t.s.list()[0]?.held?.reason).toBe("folder");
    expect(t.runs(id)).toEqual([]);
  });
});

describe("запуск", () => {
  it("модель знает, что человека рядом нет; дальше чат обычный", async () => {
    const t = setup();
    const { id } = t.s.save(task());
    const { threadId } = await t.s.run(id);
    await t.runner.idle();
    expect(t.model.requests[0]?.messages.slice(-2).map((m) => m.content)).toEqual([
      NUDGE_TEXT.schedule,
      "Проверь цены",
    ]);
    t.runner.submit(threadId, { text: "А скидки?" });
    await t.runner.idle();
    const texts = t.model.requests[1]?.messages.map((m) => m.content) ?? [];
    expect(texts.filter((x) => x === NUDGE_TEXT.schedule)).toHaveLength(1);
    expect(texts.at(-1)).toBe("А скидки?");
    // разговор человека — уже не новость расписания
    expect(t.notices).toHaveLength(1);
    // ветка этого чата — не запуск
    expect(t.store.forkThread(threadId).schedule).toBeUndefined();
    expect(t.runs(id)).toHaveLength(1);
  });

  it("по кнопке: час запуска остаётся, а задержанный запуск ею и заменяется", async () => {
    const t = setup();
    t.state.app = false;
    const { id } = t.s.save(task({ web: true }));
    await t.s.run(id);
    await t.runner.idle();
    expect(t.s.list()[0]?.nextAt).toBe(at(5, 9).toISOString());
    await t.pass(at(5, 9, 5));
    expect(t.s.list()[0]?.held?.reason).toBe("app");
    await t.s.run(id);
    await t.runner.idle();
    t.state.app = true;
    await t.pass(at(5, 9, 10));
    expect(t.runs(id)).toHaveLength(2);
  });

  it("новости: готово, предел шагов, ошибка; остановил человек — молчим", async () => {
    const replies: Reply[] = [
      { text: "## Итог\n\n| Магазин | Цена |\n|---|---|\n| **А** | 100 ₸ |" },
      { hang: true },
    ];
    const t = setup(replies);
    const { id } = t.s.save(task());
    await t.s.run(id);
    await t.runner.idle();
    expect(t.notices).toMatchObject([{ kind: "done", title: "Цены", text: "Итог Магазин Цена А 100 ₸" }]);
    const { threadId } = await t.s.run(id);
    await waitUntil(() => t.model.requests.length === 2);
    t.runner.interrupt(threadId);
    await t.runner.idle();
    expect(t.runs(id).map((r) => r.status)).toEqual(["stopped", "done"]);
    expect(t.notices).toHaveLength(1);
  });

  it("не вышло: в новости слова для человека, без вида ошибки", async () => {
    const t = setup([{ error: new ModelError("http", "Сервер ответил 500") }]);
    const { id } = t.s.save(task());
    await t.s.run(id);
    await t.runner.idle();
    expect(t.notices).toMatchObject([{ kind: "failed", text: "Сервер ответил 500" }]);
    expect(t.runs(id)).toMatchObject([{ status: "failed", unseen: true }]);
  });

  it("открыли чат — пометка ушла; удалили задачу — чаты остались", async () => {
    const t = setup();
    const { id } = t.s.save(task());
    const { threadId } = await t.s.run(id);
    await t.runner.idle();
    expect(t.runs(id)[0]?.unseen).toBe(true);
    t.s.seen(threadId);
    expect(t.runs(id)[0]?.unseen).toBeUndefined();
    t.s.remove(id);
    expect(t.s.list()).toEqual([]);
    expect(t.store.getThread(threadId)?.schedule).toBe(id);
  });

  it("начало ответа для уведомления — без разметки", () => {
    expect(plainStart("# Цены\n\n- **Creed**: от [310 800 ₸](https://a.kz/x_y_z)\n```\nкод\n```")).toBe(
      "Цены Creed: от 310 800 ₸",
    );
    const long = plainStart("слово ".repeat(100));
    expect(long.length).toBeLessThanOrEqual(161);
    expect(long.endsWith("слово…")).toBe(true);
    expect(plainStart("---\n```js\nx")).toBe("");
  });
});

describe("через протокол", () => {
  async function server(script: Reply[], ran: string[]) {
    const approvals = new ApprovalBroker();
    const policy = approvalPolicy("ask-bash");
    const base = makeTools({
      bash: {
        parameters: { type: "object", properties: { command: { type: "string" } } },
        run: async (args) => {
          ran.push(String(args.command));
          return { content: "ok" };
        },
      },
    });
    const journal = new Journal({ dir: mkdtempSync(join(dir, "logs-")), server: "http://m", secrets: [] });
    const h = await openHarness({
      baseUrl: "http://127.0.0.1:9/v1",
      dbPath: ":memory:",
      model: "fake",
      client: new FakeModel(script),
      toolHost: { ...base, approval: (c) => policy(c) },
      requestApproval: approvals.request,
      journal,
    });
    h.runner.start();
    const rpc = new RpcServer(h, approvals, new QuestionBroker(), new BrowserBroker());
    rpc.schedules.start();
    const connect = () => {
      const pair = memoryPair();
      rpc.connect(pair.server);
      return new RpcClient(pair.client, { timeoutMs: 5000 });
    };
    const entries = async (): Promise<LogEntry[]> => (await journal.list({ limit: 100 })).entries;
    return { h, rpc, connect, entries };
  }

  it("K4: действие с карточкой без человека не выполняется, даже если окон нет", async () => {
    const ran: string[] = [];
    const s = await server(
      [{ toolCalls: [call("bash", { command: "curl -X POST shop/buy" })] }, { text: "Купил" }],
      ran,
    );
    const first = s.connect();
    const notices: ScheduleNotice[] = [];
    let all: Schedule[] = [];
    first.onNotification("schedule/notice", (n) => notices.push(n));
    first.onNotification("schedule/changed", (c) => {
      all = c.schedules;
    });
    let cards = 0;
    first.onServerRequest("approval/request", () => {
      cards++;
      return new Promise(() => {});
    });
    const { schedule } = await first.request("schedule/save", task());
    const { threadId } = await first.request("schedule/run", { id: schedule.id });
    await waitUntil(() => all[0]?.runs[0]?.status === "waiting");
    await new Promise((r) => setTimeout(r, 50));
    expect(ran).toEqual([]);
    expect(notices).toEqual([
      {
        scheduleId: schedule.id,
        title: "Цены",
        kind: "waiting",
        text: "Ждёт твоего разрешения: bash: curl -X POST shop/buy",
        threadId,
      },
    ]);
    // чат ещё не открыли: карточка приходит вместе с ним, а не раньше
    expect(cards).toBe(0);
    await first.request("thread/resume", { threadId });
    await waitUntil(() => cards === 1);
    // и в новом окне она тоже есть
    const later = s.connect();
    later.onServerRequest("approval/request", async () => ({ decision: "decline" }));
    await later.request("thread/resume", { threadId });
    await waitUntil(() => all[0]?.runs[0]?.status === "done");
    expect(ran).toEqual([]);
    expect(notices.map((n) => n.kind)).toEqual(["waiting", "done"]);

    const info = async () => (await later.request("thread/list", {})).info?.[threadId];
    expect((await info())?.unseen).toBe(true);
    await later.request("thread/seen", { threadId });
    expect((await info())?.unseen).toBeUndefined();

    await later.request("schedule/setEnabled", { id: schedule.id, on: false });
    await later.request("schedule/remove", { id: schedule.id });
    await expect(later.request("schedule/run", { id: schedule.id })).rejects.toThrow("уже нет");
    const titles = (await s.entries()).filter((e) => e.kind === "action").map(logTitle);
    expect(titles).toEqual([
      "Запуск задачи: вручную. Не вышло",
      "Расписание: задача удалена",
      "Расписание: задача выключена",
      "Ответ на разрешение: отказано",
      "Запуск задачи: вручную",
      "Расписание: новая задача",
    ]);
    s.rpc.close();
    await s.h.close();
  });

  it("неверное время и пустые дни не принимаются", async () => {
    const s = await server([], []);
    const c = s.connect();
    await expect(c.request("schedule/save", task({ time: "9:00" }))).rejects.toThrow("ЧЧ:ММ");
    await expect(c.request("schedule/save", task({ days: [] }))).rejects.toThrow();
    await expect(c.request("schedule/save", task({ text: "  " }))).rejects.toThrow();
    s.rpc.close();
    await s.h.close();
  });

  it("демон сам начинает то, что пропустили без него", async () => {
    const home = mkdtempSync(join(dir, "home-"));
    const store = new SessionStore({
      path: join(home, "state.db"),
      now: () => new Date(Date.now() - 2 * 864e5),
    });
    store.saveSchedule(task());
    store.close();
    const d = await startDaemon({
      home,
      baseUrl: "http://127.0.0.1:9/v1",
      model: "fake",
      harness: { client: new FakeModel([{ text: "Готово" }]) },
    });
    try {
      await waitUntil(() => d.server.schedules.list()[0]?.runs[0]?.status === "done");
      const log = await d.harness.journal?.list({ limit: 100 });
      expect(log?.entries.map(logTitle)).toContain("Запуск задачи: по расписанию");
    } finally {
      await d.stop();
    }
  });

  it("обновление базы версии 8: чаты целы, расписание пустое", () => {
    const path = join(dir, "v8.db");
    const old = new SessionStore({ path });
    const { id } = old.createThread({ cwd: "/p", model: "m", title: "старый" });
    const t = old.getThread(id);
    old.db.exec(
      "DROP INDEX threads_schedule; DROP TABLE schedules; ALTER TABLE threads DROP COLUMN schedule; ALTER TABLE threads DROP COLUMN unseen; PRAGMA user_version = 8",
    );
    old.close();
    const s = new SessionStore({ path });
    expect(s.getThread(id)).toEqual(t);
    expect(s.listSchedules()).toEqual([]);
    expect(s.isUnseen(id)).toBe(false);
    s.close();
  });
});
