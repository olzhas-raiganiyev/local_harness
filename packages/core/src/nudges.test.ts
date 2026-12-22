import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type ChatRequest, ModelError } from "@harness/model";
import type { Item } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { call, echoTool, FakeModel, makeTools, type Reply } from "./__tests__/fakes.js";
import { SUMMARY_INSTRUCTION } from "./compaction.js";
import { MEMORY } from "./memory.js";
import { DEFAULT_NUDGES, loadNudgeOptions, NUDGE_TEXT } from "./nudges.js";
import { Runner, type RunnerOptions } from "./runner.js";
import { SKILL_MANAGE } from "./skills.js";
import { SessionStore } from "./store/store.js";

let root: string;
let store: SessionStore;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "harness-nudge-"));
  store = new SessionStore({ path: ":memory:" });
});
afterEach(() => {
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function setup(script: (req: ChatRequest, i: number) => Reply, extra: Partial<RunnerOptions> = {}) {
  const model = new FakeModel(script);
  const errors: unknown[] = [];
  const runner = new Runner({
    store,
    model,
    tools: makeTools({ echo: echoTool }),
    systemPrompt: "SYS",
    memory: { dir: join(root, "memory") },
    skills: { dir: join(root, "skills") },
    nudges: DEFAULT_NUDGES,
    maxSteps: 60,
    onError: (e) => errors.push(e),
    ...extra,
  });
  runner.start();
  const thread = store.createThread({ cwd: root, model: "fake" });
  const turn = async (text: string) => {
    runner.submit(thread.id, { text });
    await runner.idle();
  };
  const items = () => store.history(thread.id).map((h) => h.item);
  const nudges = () => items().flatMap((i) => (i.type === "nudge" ? [i.kind] : []));
  return { model, runner, turn, items, nudges, errors, thread };
}
const last = (r: ChatRequest | undefined) => String(r?.messages.at(-1)?.content);
const add = (text: string) => call(MEMORY, { action: "add", target: "user", text });
/** Каждый запрос начинается со всех сообщений предыдущего: история только дополняется. */
const appendOnly = (rs: ChatRequest[]) =>
  rs.slice(1).every((r, i) => {
    const prev = rs[i]?.messages ?? [];
    return JSON.stringify(r.messages.slice(0, prev.length)) === JSON.stringify(prev);
  });

describe("пинки", () => {
  it("память — на 10-м сообщении, перед ним, и не чаще; префикс цел", async () => {
    const s = setup(() => ({ text: "ок" }));
    for (let i = 1; i <= 9; i++) await s.turn(`m${i}`);
    expect(s.nudges()).toEqual([]);
    await s.turn("m10");
    expect(s.nudges()).toEqual(["memory"]);
    const req = s.model.requests.at(-1);
    expect(last(req)).toBe("m10");
    expect(req?.messages.at(-2)?.content).toBe(NUDGE_TEXT.memory);
    for (let i = 11; i <= 18; i++) await s.turn(`m${i}`);
    expect(s.nudges()).toHaveLength(1);
    await s.turn("m19");
    await s.turn("m20");
    expect(s.nudges()).toHaveLength(2);
    expect(appendOnly(s.model.requests)).toBe(true);
  });

  it("запись в память начинает счёт заново", async () => {
    const s = setup((req) => (last(req) === "m5" ? { toolCalls: [add("Факт")] } : { text: "ок" }));
    for (let i = 1; i <= 14; i++) await s.turn(`m${i}`);
    expect(s.nudges()).toEqual([]);
    await s.turn("m15");
    expect(s.nudges()).toEqual(["memory"]);
  });

  it("навык — после 15 вызовов, один раз; на последнем шаге не мешает", async () => {
    let k = 0;
    const s = setup(() => (k++ < 20 ? { toolCalls: [call("echo", { text: `${k}` })] } : { text: "готово" }));
    await s.turn("задача");
    expect(s.nudges()).toEqual(["skill"]);
    expect(last(s.model.requests[14])).not.toBe(NUDGE_TEXT.skill);
    expect(last(s.model.requests[15])).toBe(NUDGE_TEXT.skill);
    expect(appendOnly(s.model.requests)).toBe(true);

    k = 0;
    const short = setup(() => (k++ < 15 ? { toolCalls: [call("echo", { text: `${k}` })] } : { text: "x" }), {
      maxSteps: 16,
    });
    await short.turn("задача");
    expect(short.nudges()).toEqual([]);
  });

  it("выключаются по отдельности и целиком", async () => {
    let k = 0;
    const script = () => (k++ < 20 ? { toolCalls: [call("echo", { text: `${k}` })] } : { text: "ок" });
    const off = setup(script, { nudges: { memoryTurns: 0, skillCalls: 0, beforeCompaction: false } });
    for (let i = 0; i < 12; i++) await off.turn(`m${i}`);
    expect(off.nudges()).toEqual([]);

    expect(loadNudgeOptions(root)).toEqual(DEFAULT_NUDGES);
    const cfg = (v: unknown) => {
      writeFileSync(join(root, "config.json"), JSON.stringify({ nudges: v }));
      return loadNudgeOptions(root);
    };
    expect(cfg(false)).toBe(false);
    expect(cfg({ memoryTurns: 3, skillCalls: false, beforeCompaction: false })).toEqual({
      memoryTurns: 3,
      skillCalls: 0,
      beforeCompaction: false,
    });
    expect(cfg({ memoryTurns: "много" })).toEqual(DEFAULT_NUDGES);
  });
});

describe("сброс перед компакцией", () => {
  const LONG = "d".repeat(2000);
  const isFlush = (r: ChatRequest) => last(r) === NUDGE_TEXT.compaction;
  const isSummary = (r: ChatRequest) => last(r) === SUMMARY_INSTRUCTION;
  const run = async (flush: () => Reply, extra: Partial<RunnerOptions> = {}) => {
    let k = 0;
    const s = setup(
      (req) => {
        if (isFlush(req)) return flush();
        if (isSummary(req)) return { text: "резюме" };
        return k++ < 8 ? { toolCalls: [call("echo", { text: LONG })] } : { text: "готово" };
      },
      { contextWindow: 6000, compaction: { summaryShare: 0 }, ...extra },
    );
    await s.turn("задача");
    expect(store.listTurns(s.thread.id)[0]?.status).toBe("completed");
    return s;
  };
  const memory = () => {
    try {
      return readFileSync(join(root, "memory", "USER.md"), "utf8");
    } catch {
      return "";
    }
  };

  it("перед каждым резюме — шаг памяти с тем же префиксом; исполняются только memory и skill_manage", async () => {
    let n = 0;
    const s = await run(() => ({ toolCalls: [add(`Факт ${++n}`), call("echo", { text: "лишнее" })] }));
    const reqs = s.model.requests;
    const summaries = reqs.flatMap((r, i) => (isSummary(r) ? [i] : []));
    expect(summaries.length).toBeGreaterThan(0);
    for (const i of summaries) {
      const flush = reqs[i - 1] as ChatRequest;
      expect(isFlush(flush)).toBe(true);
      expect(flush.messages.slice(0, -1)).toEqual(reqs[i]?.messages.slice(0, -1));
      expect(flush.tools).toEqual(reqs[i]?.tools);
      expect(flush.toolChoice).toBe("auto");
    }
    expect(memory()).toContain("Факт 1");
    const calls = s.items().filter((i): i is Extract<Item, { type: "toolCall" }> => i.type === "toolCall");
    expect(calls.filter((c) => c.tool === "echo")).toHaveLength(8);
    expect(calls.every((c) => c.status === "completed")).toBe(true);
    // пары вызов — результат целы во всех запросах, у записи памяти своё сообщение ассистента
    for (const r of reqs) {
      const ids = r.messages.flatMap((m) =>
        m.role === "assistant" ? (m.toolCalls ?? []).map((c) => c.id) : [],
      );
      expect(r.messages.flatMap((m) => (m.role === "tool" ? [m.toolCallId] : []))).toEqual(ids);
      for (const m of r.messages)
        if (m.role === "assistant")
          expect(new Set((m.toolCalls ?? []).map((c) => c.name)).size).toBeLessThan(2);
    }
  });

  it("нечего сохранять — следов в истории нет; ошибка модели ход не валит", async () => {
    const none = await run(() => ({ text: "нет" }));
    expect(none.nudges()).toEqual([]);
    expect(none.items().some((i) => i.type === "agentMessage" && i.text === "нет")).toBe(false);
    const bad = await run(() => ({ error: new ModelError("http", "HTTP 500") }));
    expect(bad.errors.length).toBeGreaterThan(0);
    expect(bad.items().some((i) => i.type === "compaction" && i.kind === "summary")).toBe(true);
  });

  it("выключено флагом или без памяти и навыков — лишнего запроса нет", async () => {
    const off = await run(() => ({ text: "нет" }), {
      nudges: { ...DEFAULT_NUDGES, beforeCompaction: false },
    });
    expect(off.model.requests.some(isFlush)).toBe(false);
    expect(off.model.requests.some(isSummary)).toBe(true);
    const bare = await run(() => ({ toolCalls: [call(SKILL_MANAGE, {})] }), {
      memory: undefined,
      skills: undefined,
    } as unknown as Partial<RunnerOptions>);
    expect(bare.model.requests.some(isFlush)).toBe(false);
  });
});
