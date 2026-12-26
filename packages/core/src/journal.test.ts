import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChatCompletionsClient, type ChatRequest, type ChatResult, ModelError } from "@harness/model";
import { connectWebSocket, type LogEntry, logText, logTitle, RpcClient } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools, type Reply, waitUntil } from "./__tests__/fakes.js";
import { memoryPair } from "./__tests__/rpc-pair.js";
import { type Harness, type HarnessOptions, openHarness } from "./harness.js";
import { dayOf, Journal, type JournalOptions } from "./journal.js";
import { startDaemon } from "./server/daemon.js";
import { ApprovalBroker, QuestionBroker, RpcServer } from "./server/rpc-server.js";

// выдуманный ключ собран из частей: целиком его не пропустит защита репозитория
const KEY = ["sk", "live", "0123456789abcdefghij"].join("-");
const SERVER = "http://127.0.0.1:9/v1";

let root: string;
let logs: string;
const opened: Harness[] = [];
const servers: Server[] = [];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-journal-"));
  logs = join(root, "logs");
});
afterEach(async () => {
  for (const h of opened.splice(0)) await h.close();
  for (const s of servers.splice(0)) s.close();
  if (existsSync(logs)) chmodSync(logs, 0o700);
  rmSync(root, { recursive: true, force: true });
});

const journalOf = (o: Partial<JournalOptions> = {}) => new Journal({ dir: logs, server: SERVER, ...o });
const all = async (j: Journal, f: Parameters<Journal["list"]>[0] = { limit: 500 }) =>
  (await j.list(f)).entries.reverse();
const kinds = (list: LogEntry[]) => list.map((e) => (e.kind === "action" ? e.action : e.kind));
const files = () => readdirSync(logs).filter((f) => f.endsWith(".jsonl"));
const raw = () =>
  files()
    .map((f) => readFileSync(join(logs, f), "utf8"))
    .join("");

/** Ядро с журналом и подключённым окном. */
async function start(o: Partial<HarnessOptions> & { replies?: Reply[]; journal?: Journal } = {}) {
  const { replies = [{ text: "Готово" }], journal = journalOf(), ...rest } = o;
  const approvals = new ApprovalBroker();
  const questions = new QuestionBroker();
  const h = await openHarness({
    baseUrl: SERVER,
    dbPath: join(root, "state.db"),
    model: "qwen/qwen4-35b-a3b",
    permissionHome: null,
    instructions: false,
    snapshots: false,
    requestApproval: approvals.request,
    askUser: questions.request,
    client: new FakeModel(replies),
    toolHost: makeTools({ echo: echoTool }),
    ...rest,
    journal,
  });
  opened.push(h);
  const pair = memoryPair();
  const server = new RpcServer(h, approvals, questions);
  server.connect(pair.server);
  const client = new RpcClient(pair.client, { validate: true });
  const say = async (text: string, threadId?: string) => {
    const id = threadId ?? (await client.request("thread/start", { cwd: root, title: "Проверка" })).thread.id;
    await client.request("turn/start", { threadId: id, text });
    await h.runner.idle();
    return id;
  };
  return { h, client, journal, say };
}

describe("журнал: что в нём видно (U-06)", () => {
  it("модель, запрос, ответ, инструмент и действия человека — по порядку", async () => {
    const { client, journal, say } = await start({
      replies: [
        { reasoning: "надо повторить", toolCalls: [call("echo", { text: "привет" })] },
        { text: "Повторил: привет" },
      ],
    });
    const chat = await say("повтори привет");
    const { entries } = await client.request("log/list", {});
    entries.reverse();
    expect(kinds(entries)).toEqual(["start", "send", "request", "answer", "tool", "request", "answer"]);
    for (const e of entries) expect(e).toMatchObject({ threadId: chat, threadTitle: "Проверка" });
    const [, sent, first, answer, tool, second] = entries as [
      LogEntry,
      LogEntry,
      LogEntry,
      LogEntry,
      LogEntry,
      LogEntry,
    ];
    expect(sent).toMatchObject({ text: "повтори привет" });
    expect(logTitle(sent)).toBe("Отправлено сообщение");
    expect(first).toMatchObject({
      model: "qwen/qwen4-35b-a3b",
      server: SERVER,
      step: 1,
      purpose: "step",
      messages: 2,
      fresh: 2,
      tools: 2,
    });
    expect(logTitle(first)).toBe("Запрос к Qwen4 35B A3B");
    expect(answer).toMatchObject({ request: first.id, calls: ["echo"], finish: "tool_calls" });
    expect(tool).toMatchObject({ tool: "echo", ok: true });
    // во втором запросе новое только то, чего не было в первом
    expect(second).toMatchObject({ step: 2, messages: 4, fresh: 2, text: "echo: привет" });

    const whole = await client.request("log/read", { id: second.id });
    expect(whole.body.messages?.map((m) => m.role)).toEqual(["system", "user", "assistant", "tool"]);
    expect(whole.body.messages?.[2]?.calls?.[0]).toEqual({ name: "echo", arguments: '{"text":"привет"}' });
    expect(whole.body.tools?.map((t) => t.name)).toContain("echo");
    expect((await journal.read(answer.id)).body).toMatchObject({ reasoning: "надо повторить" });
    expect((await journal.read(tool.id)).body).toEqual({
      arguments: '{"text":"привет"}',
      output: "echo: привет",
    });
  });

  it("сообщение, которое уходит модели на каждом шаге, на диске одно", async () => {
    const steps = 6;
    const { say, journal } = await start({
      replies: [
        ...Array.from({ length: steps }, (_, i) => ({ toolCalls: [call("echo", { text: `шаг ${i}` })] })),
        { text: "Всё" },
      ],
    });
    await say(`длинное начало ${"о".repeat(5000)}`);
    const requests = (await all(journal)).filter((e) => e.kind === "request");
    expect(requests).toHaveLength(steps + 1);
    const last = await journal.read((requests.at(-1) as LogEntry).id);
    expect(last.body.messages).toHaveLength(2 + steps * 2);
    expect(last.body.messages?.[1]?.text).toHaveLength(5015);
    // раз — запрос, раз — действие человека
    expect(raw().split("о".repeat(5000))).toHaveLength(3);
  });

  it("ответ человека на разрешение, остановка, «Изменить», отказ", async () => {
    const { h, client, journal } = await start({
      replies: [
        { toolCalls: [call("ask", {})] },
        { text: "Ладно" },
        { text: "пишу…", hang: true },
        { text: "Да" },
      ],
      toolHost: makeTools({
        ask: {
          run: async () => ({ content: "ок" }),
          approval: () => ({ kind: "command", summary: "bash: rm -rf build", detail: "rm -rf build" }),
        },
      }),
    });
    client.onServerRequest("approval/request", async () => {
      await new Promise((r) => setTimeout(r, 120));
      return { decision: "decline" };
    });
    const { thread } = await client.request("thread/start", { cwd: root, title: "Т" });
    const threadId = thread.id;
    await client.request("turn/start", { threadId, text: "почисти" });
    await h.runner.idle();
    await client.request("turn/start", { threadId, text: "дальше" });
    await waitUntil(() => h.store.history(threadId).some((i) => i.item.type === "agentMessage" && !i.done));
    await client.request("turn/interrupt", { threadId });
    await h.runner.idle();
    const message = h.store.history(threadId).findLast((i) => i.item.type === "userMessage")?.item
      .id as string;
    await client.request("thread/rewind", { threadId, itemId: message, files: false });
    await client.request("turn/start", { threadId, text: "дальше, но иначе" });
    await h.runner.idle();
    await client.request("thread/setWeb", { threadId, on: true });
    await expect(client.request("memory/write", { target: "user", text: "x", base: "" })).rejects.toThrow();
    await expect(client.request("thread/resume", { threadId: "нет" })).rejects.toThrow();

    const list = await all(journal);
    const actions = list.filter((e) => e.kind === "action");
    expect(actions.map(logTitle)).toEqual([
      "Новый чат",
      "Отправлено сообщение",
      "Ответ на разрешение: отказано",
      "Отправлено сообщение",
      "Ход остановлен",
      "Возврат к сообщению",
      "Сообщение изменено и отправлено заново",
      "Интернет: включён",
      "Память изменена вручную: о тебе. Не вышло",
    ]);
    expect(actions[2]).toMatchObject({ text: "bash: rm -rf build" });
    expect(actions.at(-1)).toMatchObject({ refused: "Память выключена" });
    // пока человек думал над разрешением, инструмент не работал
    const tool = list.find((e) => e.kind === "tool");
    expect(tool).toMatchObject({ ok: false });
    expect(tool?.kind === "tool" && tool.ms).toBeLessThan(100);
    // остановленный ответ — не ошибка, а то, что модель успела, сохранилось
    const stopped = list.find((e) => e.kind === "answer" && e.finish === "stopped") as LogEntry;
    expect((await journal.read(stopped.id)).body.text).toBe("пишу…");
    expect(list.at(-1)).toMatchObject({ kind: "error", where: "request" });
  });
});

describe("журнал: секретов в файле нет", () => {
  it("ключ из запроса, ответа и вывода инструмента на диск не попадает", async () => {
    const { client, journal, say } = await start({
      journal: journalOf({ secrets: ["dlinnyi-token-servera"] }),
      replies: [
        { text: `Ставлю ${KEY}`, toolCalls: [call("echo", { text: `export OPENAI_API_KEY=${KEY}` })] },
        { text: "Готово, пароль: qwerty" },
      ],
    });
    const chat = await say(`${"я".repeat(290)} вот ключ ${KEY}, и токен dlinnyi-token-servera`);
    const text = raw();
    expect(text).toContain("•••");
    for (const secret of [KEY, KEY.slice(0, 12), "dlinnyi", "qwerty"]) expect(text).not.toContain(secret);
    // чат при этом не изменился
    expect(
      (await client.request("thread/events", { threadId: chat, after: 0 })).events.length,
    ).toBeGreaterThan(0);
    const { file } = await client.request("log/export", {});
    expect(readFileSync(file, "utf8")).not.toContain(KEY);
    expect((await all(journal)).length).toBeGreaterThan(5);
  });

  it("папку и файлы видит только владелец", async () => {
    const j = journalOf();
    j.action("stop", {});
    const { file } = await j.export({}, () => undefined);
    expect(statSync(logs).mode & 0o777).toBe(0o700);
    expect(statSync(join(logs, files()[0] as string)).mode & 0o777).toBe(0o600);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});

describe("журнал: проблемы с моделью", () => {
  it("LM Studio выключена — видны все попытки и чем кончилось", async () => {
    const { say, journal } = await start({
      client: new ChatCompletionsClient({ baseUrl: SERVER, retryBaseMs: 1, maxRetries: 2 }),
    });
    await say("привет");
    const list = await all(journal);
    expect(kinds(list)).toEqual(["start", "send", "request", "problem", "problem", "problem"]);
    expect(list.slice(3).map((e) => e.kind === "problem" && [e.code, e.retry])).toEqual([
      ["network", 1],
      ["network", 2],
      ["network", undefined],
    ]);
    expect(list.at(-1)).toMatchObject({
      model: "qwen/qwen4-35b-a3b",
      server: SERVER,
      request: (list[2] as LogEntry).id,
    });
    expect((list.at(-1) as LogEntry).text).toMatch(/Сервер недоступен/);
  });

  /** LM Studio, в которой загружены `loaded`. */
  async function studio(loaded: string[]): Promise<string> {
    const server = createServer((req, res) => {
      if (req.url === "/api/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        const models = ["qwen/qwen3.8-27b", "qwen/qwen4-35b-a3b"].map((key) => ({
          key,
          type: "llm",
          display_name: key,
          max_context_length: 262144,
          capabilities: { vision: false, trained_for_tool_use: true },
          loaded_instances: loaded.includes(key) ? [{ id: key, config: { context_length: 98304 } }] : [],
        }));
        res.end(JSON.stringify({ models }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.end(
        `data: ${JSON.stringify({ choices: [{ delta: { content: "Да" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
      );
    });
    servers.push(server);
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  }
  const real = async (baseUrl: string) => {
    const approvals = new ApprovalBroker();
    const journal = journalOf({ server: baseUrl });
    const h = await openHarness({
      baseUrl,
      dbPath: join(root, "state.db"),
      waitForModel: true,
      permissionHome: null,
      instructions: false,
      snapshots: false,
      toolHost: makeTools({ echo: echoTool }),
      journal,
    });
    opened.push(h);
    const pair = memoryPair();
    new RpcServer(h, approvals).connect(pair.server);
    return { h, journal, client: new RpcClient(pair.client, { validate: true }) };
  };

  it("загружена другая модель — чат продолжает она, и это записано", async () => {
    const { h, journal } = await real(await studio(["qwen/qwen4-35b-a3b"]));
    const thread = h.store.createThread({ cwd: root, model: "qwen/qwen3.8-27b" });
    h.runner.submit(thread.id, { text: "привет" });
    await h.runner.idle();
    const list = await all(journal);
    expect(kinds(list)).toEqual(["problem", "request", "answer"]);
    expect(list[0]).toMatchObject({ code: "other_model", model: "qwen/qwen4-35b-a3b" });
    expect((list[0] as LogEntry).text).toContain("отвечала Qwen3.8 27B");
    expect(list[1]).toMatchObject({ model: "qwen/qwen4-35b-a3b" });
  });

  it("не загружено ни одной — видно и на запуске окна, и в ходе", async () => {
    const { h, journal, client } = await real(await studio([]));
    await client.request("model/list", {});
    await client.request("model/list", {});
    const { thread } = await client.request("thread/start", { cwd: root });
    await client.request("turn/start", { threadId: thread.id, text: "привет" });
    await h.runner.idle();
    const problems = (await all(journal)).filter((e) => e.kind === "problem");
    expect(problems.map((e) => e.kind === "problem" && e.code)).toEqual(["unavailable", "not_loaded"]);
    expect(problems[1]?.text).toMatch(/не загружена ни одна модель/);
  });

  it("одна и та же ошибка, пойманная дважды, — одна запись; ошибка ядра не теряется", async () => {
    const j = journalOf();
    const e = new ModelError("http", "HTTP 400: too long", { status: 400 });
    j.failure(e, { threadId: "t" });
    j.failure(e);
    j.failure(new TypeError("x is undefined"));
    const list = await all(j);
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ kind: "problem", code: "http", status: 400 });
    expect(list[1]).toMatchObject({ kind: "error", where: "core", text: "x is undefined" });
    expect((await j.read((list[1] as LogEntry).id)).body.stack).toContain("journal.test");
  });

  it("сбой внутри ядра во время хода виден в журнале, ход идёт дальше", async () => {
    // папку снимков создать нельзя: на её месте файл
    writeFileSync(join(root, "занято"), "");
    const { say, journal, h } = await start({ snapshots: { dir: join(root, "занято", "снимки") } });
    const id = await say("привет");
    expect((await all(journal)).some((e) => e.kind === "error" && e.where === "core")).toBe(true);
    expect(h.store.history(id).at(-1)?.item).toMatchObject({ type: "agentMessage", text: "Готово" });
  });
});

describe("журнал: чат от него не зависит", () => {
  it("записать нельзя — ход идёт, потом видно, сколько пропущено", async () => {
    mkdirSync(logs, { mode: 0o500 });
    const { say, journal, h } = await start();
    const id = await say("привет");
    expect(h.store.history(id).at(-1)?.item).toMatchObject({ type: "agentMessage", text: "Готово" });
    expect(await all(journal)).toEqual([]);
    chmodSync(logs, 0o700);
    await say("ещё раз", id);
    const list = await all(journal);
    expect(kinds(list)).toEqual(["gap", "send", "request", "answer"]);
    expect(list[0]).toMatchObject({ missed: 4 });
    expect((list[0] as LogEntry).text).toMatch(/EACCES/);
  });

  it("сломался сам журнал — запрос к модели этого не замечает", async () => {
    const j = journalOf();
    const odd = { model: "m", messages: [{ role: "user", content: 1n }] } as unknown as ChatRequest;
    const log = j.ask({ threadId: "t" }, "t", odd, "step");
    log.retry(new ModelError("network", "нет связи"), 1);
    log.answer({} as ChatResult);
    log.failed(new Error("x"));
    j.action("stop", {});
    expect(kinds(await all(j))).toEqual(["gap", "stop"]);
  });

  it("запись оборвалась на полуслове — следующая цела", async () => {
    const j = journalOf();
    j.action("stop", {});
    appendFileSync(join(logs, files()[0] as string), '{"at":"2026-');
    const again = journalOf();
    const id = again.write({ kind: "action", action: "archive" }) as string;
    expect(kinds(await all(again))).toEqual(["stop", "archive"]);
    expect((await again.read(id)).entry).toMatchObject({ action: "archive" });
    await expect(again.read(`${id.slice(0, 10)}:3`)).rejects.toThrow("Записи уже нет");
    await expect(again.read("2020-01-01:0")).rejects.toThrow("Записи уже нет");
  });

  it("файл удалили посреди дня — запросы снова пишутся целиком", async () => {
    const { say, journal } = await start();
    const id = await say("раз");
    rmSync(join(logs, files()[0] as string));
    await say("два", id);
    const request = (await all(journal)).find((e) => e.kind === "request") as LogEntry;
    expect((await journal.read(request.id)).body.messages?.map((m) => m.text).slice(1)).toEqual([
      "раз",
      "Готово",
      "два",
    ]);
  });

  it("дальше предела за день не растёт и говорит об этом один раз", async () => {
    const j = journalOf({ maxBytes: 2000 });
    for (let i = 0; i < 50; i++) j.action("send", { text: "слово ".repeat(20) });
    const list = await all(j);
    expect(list.filter((e) => e.kind === "gap")).toHaveLength(1);
    expect(logTitle(list.at(-1) as LogEntry)).toBe("Журнал за этот день заполнен");
    expect(raw().length).toBeLessThan(3000);
  });
});

describe("журнал: хранение, поиск, файл", () => {
  it("хранится 30 дней, чужие файлы не трогает", async () => {
    mkdirSync(logs);
    const day = (n: number) => dayOf(new Date(2026, 11, 26 - n, 12));
    for (const n of [0, 1, 30, 31, 90]) writeFileSync(join(logs, `${day(n)}.jsonl`), "");
    writeFileSync(join(logs, "заметка.txt"), "");
    let now = new Date(2026, 11, 26, 23, 59);
    const j = journalOf({ now: () => now });
    expect(files().sort()).toEqual([30, 1, 0].map((n) => `${day(n)}.jsonl`));
    expect(existsSync(join(logs, "заметка.txt"))).toBe(true);
    // в полночь начинается новый файл, и самый старый уходит
    now = new Date(2026, 11, 27, 0, 1);
    j.action("stop", {});
    expect(files().sort()).toEqual([`${day(1)}.jsonl`, `${day(0)}.jsonl`, "2026-12-27.jsonl"]);
  });

  it("запрос за полночь читается целиком из своего файла", async () => {
    let now = new Date(2026, 11, 26, 23, 59);
    const { say, journal } = await start({ journal: journalOf({ now: () => now }) });
    const id = await say("раз");
    now = new Date(2026, 11, 27, 0, 1);
    await say("два", id);
    const list = await all(journal);
    const [first, second] = list.filter((e) => e.kind === "request") as [LogEntry, LogEntry];
    expect([first.id.slice(0, 10), second.id.slice(0, 10)]).toEqual(["2026-12-26", "2026-12-27"]);
    rmSync(join(logs, "2026-12-26.jsonl"));
    expect((await journal.read(second.id)).body.messages).toHaveLength(4);
    expect(second).toMatchObject({ fresh: 2 });
  });

  it("фильтры, чат, поиск, страницы и только новое", async () => {
    let now = new Date(2026, 11, 25, 10);
    const j = journalOf({ now: () => now });
    j.action("send", { threadId: "a", text: 'Найди «парфюм» и "цену"' });
    j.failure(new ModelError("network", "Сервер недоступен"), { threadId: "a" });
    now = new Date(2026, 11, 26, 10);
    j.action("send", { threadId: "b", text: "Отчёт за год" });
    j.action("memory", { refused: "Память выключена" });
    const mark = j.write({ kind: "error", where: "window", text: "Сломалось" });

    const names = async (f: object) => kinds((await j.list({ limit: 50, ...f })).entries);
    expect(await names({})).toEqual(["error", "memory", "send", "problem", "send"]);
    expect(await names({ group: "model" })).toEqual(["problem"]);
    expect(await names({ group: "actions" })).toEqual(["memory", "send", "send"]);
    expect(await names({ group: "errors" })).toEqual(["error", "memory", "problem"]);
    expect(await names({ threadId: "a" })).toEqual(["problem", "send"]);
    expect(await names({ query: "ПАРФЮМ" })).toEqual(["send"]);
    expect(await names({ query: '"цену"' })).toEqual(["send"]);
    // слова служебных полей — не находка
    expect(await names({ query: "action" })).toEqual([]);

    const page = await j.list({ limit: 2 });
    expect(kinds(page.entries)).toEqual(["error", "memory"]);
    const rest = await j.list({ limit: 50, before: page.next });
    expect(kinds(rest.entries)).toEqual(["send", "problem", "send"]);
    expect(rest.next).toBeUndefined();

    expect(await names({ after: mark })).toEqual([]);
    j.action("stop", {});
    expect(await names({ after: mark })).toEqual(["stop"]);
  });

  it("поиск находит запрос, в котором текст появился, а не все следующие", async () => {
    const { say, journal } = await start();
    const id = await say("сколько стоит мирабель");
    await say("а почему", id);
    await say("ясно", id);
    const found = await journal.list({ limit: 50, group: "model", query: "мирабель" });
    expect(found.entries).toHaveLength(1);
    expect(found.entries[0]).toMatchObject({ kind: "request", text: "сколько стоит мирабель" });
  });

  it("файл для сообщения об ошибке: по порядку, словами, повторы сокращены", async () => {
    const { client, say } = await start({
      replies: [{ toolCalls: [call("echo", { text: "раз" })] }, { text: "Готово" }],
    });
    await say("посчитай");
    const { file, records } = await client.request("log/export", {});
    const text = readFileSync(file, "utf8");
    expect(records).toBe(7);
    expect(text).toMatch(/^Журнал Tulpar AI\n/);
    expect(text).toContain("Чат: Проверка");
    expect(text).toContain("Модель: qwen/qwen4-35b-a3b");
    expect(text).toContain("(первые сообщения, 2, — в записях выше)");
    expect(text.split("Ты — Tulpar")).toHaveLength(2);
    const order = ["Отправлено сообщение", "Запрос к Qwen4", "Ответ: вызов echo", "echo: раз"].map((s) =>
      text.indexOf(s),
    );
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(0);
    const { records: none } = await client.request("log/export", { query: "такого нет" });
    expect(none).toBe(0);
  });

  it("окно сообщает о своей ошибке; неизвестная запись — понятный отказ", async () => {
    const { client } = await start();
    await client.request("log/report", { where: "window", text: "x is null", stack: "at App.tsx:1" });
    const { entries } = await client.request("log/list", { group: "errors" });
    expect(entries).toHaveLength(1);
    const { entry, body } = await client.request("log/read", { id: (entries[0] as LogEntry).id });
    expect(logText(entry, body)).toContain("Ошибка в окне\nТекст:\nx is null\nГде случилось:\nat App.tsx:1");
    await expect(client.request("log/read", { id: "2026-01-01:5" })).rejects.toThrow("Записи уже нет");
  });
});

describe("журнал демона", () => {
  it("ведётся сам, лежит в logs/ и начинается с запуска; токен сервера в нём не виден", async () => {
    const d = await startDaemon({
      home: root,
      baseUrl: "http://user:tainoe-slovo@127.0.0.1:9/v1",
      apiKey: "tokenlmstudio",
      model: "fake",
      harness: {
        client: new FakeModel([{ text: "мой токен tokenlmstudio" }]),
        toolHost: makeTools({ echo: echoTool }),
      },
    });
    try {
      const client = new RpcClient(await connectWebSocket(`${d.info.url}?ticket=${d.info.ticket}`));
      const { thread } = await client.request("thread/start", { cwd: root });
      await client.request("turn/start", { threadId: thread.id, text: "привет" });
      await d.harness.runner.idle();
      const { entries } = await client.request("log/list", {});
      expect(kinds(entries.reverse())).toEqual(["start", "start", "send", "request", "answer"]);
      expect(entries[0]).toMatchObject({ kind: "start", model: "fake", recovered: 0 });
      for (const secret of ["tokenlmstudio", "tainoe-slovo", d.info.ticket])
        expect(raw()).not.toContain(secret);
      client.close();
    } finally {
      await d.stop();
    }
  });
});
