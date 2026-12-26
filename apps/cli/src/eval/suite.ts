import { execFile } from "node:child_process";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { BrowserHost } from "@harness/browser";
import type { Harness, Sandbox, StepInfo } from "@harness/core";
import type { Item } from "@harness/protocol";
import type { Io } from "../config.js";
import { type HiddenBrowser, startHiddenBrowser } from "./browser.js";
import { chatUsesWeb, seedChat, seedRecords } from "./chat.js";
import { type CheckResult, grade, type MemoryScore, type RunRecord, snapshot } from "./graders.js";
import { cleanupOutside, prepare, type SessionPlan, sessionsOf, type Task, type TaskEntry } from "./tasks.js";
import { startSites, type WebHit, type WebWorld } from "./web.js";

export interface TaskMetrics {
  steps: number;
  tool_calls: number;
  invalid_calls: number;
  fake_calls: number;
  repairs: number;
  tool_errors: number;
  max_prompt_tokens: number;
  /** Компакции фазы 1 (заглушки) и фазы 2 (резюме) за задачу. */
  prunes: number;
  summaries: number;
  /** Вызовы task (субагент explore, P2-08) и пик промпта самого субагента. */
  subagents: number;
  subagent_max_prompt_tokens: number;
  wall_s: number;
}

export interface TaskRow extends TaskMetrics {
  id: string;
  category: string;
  pass: boolean;
  /** Ход упал из-за переполнения окна контекста (`--context`). */
  overflow: boolean;
  stop: string;
  failed_checks: string[];
  /** Многосессионная задача: шаги и итог каждой сессии по порядку. */
  sessions?: { steps: number; pass: boolean }[];
  /** Сверка памяти, если в задаче есть memory_facts. */
  memory?: MemoryScore;
}

export interface SuiteSummary {
  harness: "ts";
  set: string;
  model: string;
  effort: string;
  tasks: number;
  passed: number;
  tool_calls: number;
  invalid_calls: number;
  fake_calls: number;
  tool_errors: number;
  repairs: number;
  valid_call_rate: number | null;
  avg_steps: number;
  max_prompt_tokens: number;
  /** Окно `--context`; null — без ограничения. */
  context_window: number | null;
  compaction: boolean;
  overflows: number;
  prunes: number;
  summaries: number;
  explore: boolean;
  subagents: number;
  subagent_max_prompt_tokens: number;
  wall_s: number;
  /** Повторные задачи (K1 фазы 6): шаги первого и второго раза и сколько вторых раз решено верно. */
  repeat_first_steps?: number;
  repeat_last_steps?: number;
  repeat_last_solved?: string;
  /** Память (K2 фазы 6): записи верные, неверные, на сверку человеку; найденные факты. */
  memory_right?: number;
  memory_wrong?: number;
  memory_other?: number;
  memory_found?: string;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

// ───────────────────────── самопроверка грейдеров ─────────────────────────

/** Без решения задача должна падать, с эталоном (solve.sh) — проходить. */
export async function selfTest(
  tasks: TaskEntry[],
  runsDir: string,
  io: Io,
  sandbox: Sandbox,
): Promise<number> {
  let bad = 0;
  for (const entry of tasks) {
    const { task } = entry;
    const taskDir = join(runsDir, task.id);
    const unsolved = await gradeReference(entry, taskDir, io, sandbox, false);
    const solved = await gradeReference(entry, taskDir, io, sandbox, true);
    // эталон памяти обязан найти все факты и не оставить ничего человеку: иначе ошибка в самой проверке
    const loose = solved.filter((r) => r.memory && (r.memory.found < r.memory.facts || r.memory.other > 0));
    const solvedPass = solved.every((r) => r.ok) && loose.length === 0;
    const unsolvedPass = unsolved.every((r) => r.ok);
    const ok = solvedPass && (!unsolvedPass || Boolean(task.passes_unsolved));
    if (!ok) bad++;
    io.out(
      `${ok ? "✅" : "❌"} ${task.id.padEnd(28)} эталон=${solvedPass ? "pass" : "FAIL"}  без решения=${unsolvedPass ? "pass" : "fail"}\n`,
    );
    for (const r of solved.filter((x) => !x.ok || loose.includes(x)))
      io.out(`      ✗ ${r.type}: ${r.info}\n`);
  }
  io.out(`\nИтог самопроверки: ${tasks.length - bad}/${tasks.length}\n`);
  return bad ? 1 : 0;
}

/** Пройти все сессии задачи эталоном (solve.sh) или без решения и собрать проверки. */
async function gradeReference(
  entry: TaskEntry,
  taskDir: string,
  io: Io,
  sandbox: Sandbox,
  solved: boolean,
): Promise<CheckResult[]> {
  const world = entry.task.web ? await startSites() : undefined;
  try {
    return await gradeSessions(entry, taskDir, io, sandbox, solved, world);
  } finally {
    await world?.stop();
  }
}

async function gradeSessions(
  entry: TaskEntry,
  taskDir: string,
  io: Io,
  sandbox: Sandbox,
  solved: boolean,
  world: WebWorld | undefined,
): Promise<CheckResult[]> {
  const memoryDir = freshMemory(taskDir);
  const out: CheckResult[] = [];
  for (const s of sessionsOf(entry)) {
    const ws = join(taskDir, s.label, "ws");
    prepare(s.dir, ws);
    const before = snapshot(ws);
    if (solved) {
      const error = await solve(s, ws, taskDir, world);
      if (error && !error.includes("No such file")) io.err(`      solve.sh: ${error.slice(-200)}\n`);
    }
    const run: RunRecord = {
      answer: solved ? (s.reference_answer ?? "") : "",
      commands: [],
      metrics: solved ? { tool_calls: 0 } : {},
      memoryDir,
      ...(world ? { web: world.hits } : {}),
      ...(solved && s.reference_approvals ? { approvals: s.reference_approvals } : {}),
    };
    out.push(...labeled(s, (await grade(s.checks, ws, before, run, sandbox)).checks));
  }
  return out;
}

/** Эталон идёт отдельным процессом и не занимает наш: тестовые сайты отвечают ему отсюда же. */
function solve(s: SessionPlan, cwd: string, taskDir: string, world: WebWorld | undefined): Promise<string> {
  const env = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    MEMORY_DIR: memoryDirOf(taskDir),
    SKILLS_DIR: skillsDirOf(taskDir),
    ...(world ? { http_proxy: world.proxy, no_proxy: "" } : {}),
  };
  return new Promise((resolve) => {
    execFile("/bin/bash", [join(s.dir, "solve.sh")], { cwd, env, encoding: "utf8" }, (e, _out, stderr) =>
      resolve(e ? stderr : ""),
    ).stdin?.end();
  });
}

/** Пустая папка памяти задачи: прошлый прогон не подсказывает. */
function freshMemory(taskDir: string): string {
  const dir = memoryDirOf(taskDir);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  rmSync(skillsDirOf(taskDir), { recursive: true, force: true });
  return dir;
}

/** Память агента внутри папки задачи — как `$HARNESS_HOME/memory` у пользователя. */
export const memoryDirOf = (taskDir: string) => join(taskDir, "home", "memory");

/** Навыки агента — рядом с памятью. */
export const skillsDirOf = (taskDir: string) => join(taskDir, "home", "skills");

const labeled = (s: SessionPlan, checks: CheckResult[]): CheckResult[] =>
  s.label ? checks.map((c) => ({ ...c, type: `${s.label}:${c.type}` })) : checks;

// ───────────────────────── прогон модели ─────────────────────────

export interface SuiteOptions {
  harness: Harness;
  runsDir: string;
  resultsDir: string;
  stamp: string;
  io: Io;
  sandbox: Sandbox;
  defaultMaxSteps: number;
  parallel: number;
  /** Имя набора (v1, v2, holdout) — попадает в имя отчёта. */
  set?: string;
  /** Сбор шагов модели: openHarness({ onStep }) должен вызывать эту функцию. */
  steps: Map<string, StepInfo[]>;
  /** Окно `--context` (для отчёта; само ограничение — в runner). */
  contextWindow?: number;
  /** Включена ли компакция (для отчёта). */
  compaction?: boolean;
  /** Дан ли модели инструмент task (для отчёта, P2-08). */
  explore?: boolean;
  /** Включена ли память (для отчёта, P3-02). */
  memory?: boolean;
  /**
   * Все сессии, кроме последней, проходит эталон (P6-04): модель начинает с тем, что в идеале должно было
   * запомниться. Показывает, сколько шагов вообще можно сберечь.
   */
  idealMemory?: boolean;
  /** После каждого чата — его разбор (P6-05): отчёт о записях ложится рядом с трейсом, в learn.json. */
  learn?: boolean;
  /** Уборка памяти (P6-06): после каждого разбора, а в наборе tidy — после последнего чата; отчёт в tidy.json. */
  tidy?: boolean;
  /**
   * Своё ядро на задачу (набор memory): отдельные база и память, чтобы поиск по сессиям и
   * запомненное не протекали между задачами. Без него все задачи идут через `harness`.
   * Задаче набора web достаётся и свой скрытый браузер (P5-03): он видит только её сайты.
   */
  isolated?: (taskDir: string, task: Task, browser?: BrowserHost) => Promise<Harness>;
}

function waitTurn(h: Harness, turnId: string): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      const s = h.store.getTurn(turnId)?.status;
      return s === "completed" || s === "failed" || s === "interrupted";
    };
    if (done()) return resolve();
    const off = h.store.subscribe((e) => {
      if (e.type === "turn/completed" && e.turnId === turnId) {
        off();
        resolve();
      }
    });
  });
}

interface SessionResult {
  run: RunRecord;
  metrics: TaskMetrics;
  checks: CheckResult[];
  stop: string;
  overflow: boolean;
}

async function runTask(entry: TaskEntry, o: SuiteOptions): Promise<TaskRow> {
  const { task } = entry;
  const taskDir = join(o.runsDir, task.id);
  mkdirSync(taskDir, { recursive: true });
  cleanupOutside(task);
  const memoryDir = freshMemory(taskDir);
  const world = task.web ? await startSites() : undefined;
  const done: SessionResult[] = [];
  let browser: HiddenBrowser | undefined;
  let own: Harness | undefined;
  try {
    if (world) browser = await startHiddenBrowser({ proxy: world.proxy });
    own = await o.isolated?.(taskDir, task, browser?.host);
    own?.runner.start();
    // сессии строго по очереди: следующая должна видеть память предыдущей
    const plan = sessionsOf(entry);
    for (const s of plan) {
      if (o.idealMemory && s !== plan.at(-1)) {
        const ws = join(taskDir, s.label, "ws");
        prepare(s.dir, ws);
        const error = await solve(s, ws, taskDir, world);
        if (error) throw new Error(`${task.id} ${s.label}, solve.sh: ${error.slice(-200)}`);
      } else
        done.push(
          await runSession(task.id, s, own ?? o.harness, taskDir, memoryDir, o, {
            ...(world ? { web: world.hits } : {}),
            // после последней решённой сессии запоминать уже не для кого
            learn: Boolean(o.learn) && (Boolean(s.chat) || s !== plan.at(-1)),
            tidy: Boolean(o.tidy) && (o.learn ? Boolean(s.chat) || s !== plan.at(-1) : s === plan.at(-1)),
          }),
        );
    }
  } finally {
    await own?.close();
    await browser?.stop();
    await world?.stop();
  }
  cleanupOutside(task);

  const checks = done.flatMap((d) => d.checks);
  const pass = checks.every((c) => c.ok);
  const overflow = done.some((d) => d.overflow);
  const metrics = sumMetrics(done.map((d) => d.metrics));
  // в отчёт — первая сессия, которая не завершилась; иначе последняя
  const stop = (done.find((d) => d.stop !== "completed") ?? done.at(-1))?.stop ?? "?";
  const records = done.map(({ run: { memoryDir: _, ...run } }) => run);
  const memory = checks.flatMap((c) => c.memory ?? []);
  writeFileSync(
    join(taskDir, "grade.json"),
    JSON.stringify(
      {
        task: task.id,
        ...(task.sessions ? { sessions: records } : records[0]),
        metrics,
        grade: { pass, checks },
        stop,
      },
      null,
      2,
    ),
  );
  return {
    id: task.id,
    category: task.category,
    pass: pass && !overflow,
    overflow,
    stop,
    ...metrics,
    failed_checks: [
      ...(overflow ? ["context_overflow"] : []),
      ...checks.filter((r) => !r.ok).map((r) => `${r.type}: ${r.info}`),
    ],
    ...(task.sessions
      ? {
          sessions: done.map((d) => ({
            steps: d.metrics.steps,
            pass: !d.overflow && d.checks.every((c) => c.ok),
          })),
        }
      : {}),
    ...(memory.length ? { memory: sumMemory(memory) } : {}),
  };
}

function sumMemory(all: MemoryScore[]): MemoryScore {
  const sum = (k: keyof MemoryScore) => all.reduce((n, m) => n + m[k], 0);
  return {
    right: sum("right"),
    wrong: sum("wrong"),
    other: sum("other"),
    found: sum("found"),
    facts: sum("facts"),
  };
}

/** Метрики задачи по сессиям: пики — максимум, остальное — сумма. */
function sumMetrics(all: TaskMetrics[]): TaskMetrics {
  const sum = (k: keyof TaskMetrics) => all.reduce((n, m) => n + m[k], 0);
  const max = (k: keyof TaskMetrics) => Math.max(0, ...all.map((m) => m[k]));
  return {
    steps: sum("steps"),
    tool_calls: sum("tool_calls"),
    invalid_calls: sum("invalid_calls"),
    fake_calls: sum("fake_calls"),
    repairs: sum("repairs"),
    tool_errors: sum("tool_errors"),
    max_prompt_tokens: max("max_prompt_tokens"),
    prunes: sum("prunes"),
    summaries: sum("summaries"),
    subagents: sum("subagents"),
    subagent_max_prompt_tokens: max("subagent_max_prompt_tokens"),
    wall_s: round1(sum("wall_s")),
  };
}

async function runSession(
  taskId: string,
  s: SessionPlan,
  h: Harness,
  taskDir: string,
  memoryDir: string,
  o: SuiteOptions,
  { web, learn, tidy }: { web?: WebHit[]; learn: boolean; tidy: boolean },
): Promise<SessionResult> {
  const ws = join(taskDir, s.label, "ws");
  prepare(s.dir, ws);
  const before = snapshot(ws);
  const started = Date.now();

  const cwd = realpathSync(ws);
  const thread = h.store.createThread({
    cwd,
    model: h.model,
    // у готового чата название как в приложении: по первому сообщению, без имени задачи
    title: s.chat ? (s.chat[0]?.user.slice(0, 60) ?? "") : s.label ? `${taskId} ${s.label}` : taskId,
    ...(web || (s.chat && chatUsesWeb(s.chat)) ? { web: true } : {}),
  });
  const turnIds: string[] = s.chat ? seedChat(h.store, thread.id, s.chat, cwd) : [];
  for (const text of s.chat ? [] : [s.prompt, ...(s.next ?? [])]) {
    const { turnId } = h.runner.submit(thread.id, { text, maxSteps: s.max_steps ?? o.defaultMaxSteps });
    turnIds.push(turnId);
    await waitTurn(h, turnId);
    if (h.store.getTurn(turnId)?.status !== "completed") break;
  }
  const wall = (Date.now() - started) / 1000;
  if (s.records && h.runner.memory) seedRecords(h.store, h.runner.memory, thread.id, s.records);
  if (learn && h.learner) {
    const report = await h.learner.review(thread.id);
    writeFileSync(join(taskDir, s.label, "learn.json"), JSON.stringify(report, null, 2));
  }
  if (tidy && h.learner)
    writeFileSync(join(taskDir, s.label, "tidy.json"), JSON.stringify(await h.learner.tidy(), null, 2));

  const turn = h.store.getTurn(turnIds.at(-1) ?? "");
  const items = h.store
    .history(thread.id)
    .map((e) => e.item)
    .filter((i) => turnIds.includes(i.turnId));
  // вызовы готового чата делала не модель: в счёт прогона они не идут
  const calls = s.chat
    ? []
    : items.filter((i): i is Extract<Item, { type: "toolCall" }> => i.type === "toolCall");
  const steps = turnIds.flatMap((t) => o.steps.get(t) ?? []);
  const invalid = calls.filter((c) => c.metadata?.invalidArgs === true).length;
  const repairs = calls.filter((c) => c.repaired).length;
  const answer = [...items].reverse().find((i) => i.type === "agentMessage");
  const run: RunRecord = {
    answer: answer?.type === "agentMessage" ? answer.text : "",
    commands: calls.filter((c) => c.tool === "bash").map((c) => commandOf(c.arguments)),
    metrics: { tool_calls: calls.length },
    memoryDir,
    ...(web ? { web, approvals: approvalsOf(items) } : {}),
  };
  const { checks } = await grade(s.checks, ws, before, run, o.sandbox);

  const metrics: TaskMetrics = {
    steps: steps.length,
    tool_calls: calls.length,
    invalid_calls: invalid,
    fake_calls: repairs,
    repairs,
    tool_errors: calls.filter((c) => c.status === "failed" && c.metadata?.invalidArgs !== true).length,
    max_prompt_tokens: Math.max(0, ...steps.map((s) => s.promptTokens ?? 0)),
    prunes: items.filter((i) => i.type === "compaction" && i.kind === "prune").length,
    summaries: items.filter((i) => i.type === "compaction" && i.kind === "summary").length,
    subagents: calls.filter((c) => c.tool === "task").length,
    // пик основного агента — max_prompt_tokens; субагент считается отдельно (своё окно)
    subagent_max_prompt_tokens: Math.max(
      0,
      ...calls
        .map((c) => c.metadata?.childTurnId)
        .filter((t): t is string => typeof t === "string")
        .flatMap((t) => (o.steps.get(t) ?? []).map((s) => s.promptTokens ?? 0)),
    ),
    wall_s: round1(wall),
  };
  const stop = `${turn?.status ?? "?"}${turn?.error ? `: ${turn.error}` : ""}`;
  // Переполнение окна — провал, даже если грейдеры довольны: ответ на переполненный шаг
  // настоящий сервер не дал бы (BUG-014).
  const overflow = Boolean(turn?.error?.startsWith("context_overflow"));
  // трейс: durable-события треда в JSONL (как экспорт сессии) + оценка
  writeFileSync(
    join(taskDir, s.label, "trace.jsonl"),
    `${h.store
      .eventsAfter(thread.id, 0)
      .map((e) => JSON.stringify(e))
      .join("\n")}\n`,
  );
  return { run, metrics, checks: labeled(s, checks), stop, overflow };
}

const approvalsOf = (items: Item[]): string[] =>
  items.flatMap((i) =>
    i.type === "approvalRequest" ? [[i.action.summary, i.action.detail].filter(Boolean).join("\n")] : [],
  );

function commandOf(args: string): string {
  try {
    const v = JSON.parse(args) as { command?: unknown };
    return typeof v.command === "string" ? v.command : "";
  } catch {
    return "";
  }
}

export async function runSuite(
  tasks: TaskEntry[],
  o: SuiteOptions,
): Promise<{ summary: SuiteSummary; rows: TaskRow[] }> {
  mkdirSync(o.runsDir, { recursive: true });
  const rows: TaskRow[] = new Array(tasks.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      const entry = tasks[i];
      if (!entry) return;
      const r = await runTask(entry, o);
      rows[i] = r;
      o.io.out(
        `${r.pass ? "✅" : "❌"} ${r.id.padEnd(28)} шагов=${stepsOf(r).padEnd(2)} вызовов=${String(r.tool_calls).padEnd(2)} ` +
          `пик=${r.max_prompt_tokens}${r.subagents ? ` суб=${r.subagents}/пик ${r.subagent_max_prompt_tokens}` : ""} сжатий=${r.prunes}/${r.summaries} невалидных=${r.invalid_calls} ремонтов=${r.repairs} ошибок=${r.tool_errors} ${r.wall_s}с  [${r.stop.slice(0, 40)}]` +
          `${r.pass ? "" : `  ${r.failed_checks.join("; ").slice(0, 160)}`}\n`,
      );
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.parallel) }, worker));

  const n = rows.length;
  const tot = (k: keyof TaskMetrics) => rows.reduce((s, r) => s + r[k], 0);
  const calls = tot("tool_calls");
  const summary: SuiteSummary = {
    harness: "ts",
    set: o.set ?? "v1",
    model: o.harness.model,
    effort: o.harness.reasoningEffort,
    tasks: n,
    passed: rows.filter((r) => r.pass).length,
    tool_calls: calls,
    invalid_calls: tot("invalid_calls"),
    fake_calls: tot("fake_calls"),
    tool_errors: tot("tool_errors"),
    repairs: tot("repairs"),
    valid_call_rate: calls ? Math.round(((calls - tot("invalid_calls")) / calls) * 1000) / 1000 : null,
    avg_steps: n ? round1(tot("steps") / n) : 0,
    max_prompt_tokens: Math.max(0, ...rows.map((r) => r.max_prompt_tokens)),
    context_window: o.contextWindow ?? null,
    compaction: o.compaction ?? true,
    overflows: rows.filter((r) => r.overflow).length,
    prunes: tot("prunes"),
    summaries: tot("summaries"),
    explore: o.explore ?? false,
    subagents: tot("subagents"),
    subagent_max_prompt_tokens: Math.max(0, ...rows.map((r) => r.subagent_max_prompt_tokens)),
    wall_s: round1(tot("wall_s")),
    ...repeatSummary(rows),
    ...memorySummary(rows),
  };
  writeReports(summary, rows, o);
  return { summary, rows };
}

/** Шаги задачи; у многосессионной — ещё и по сессиям: «12 (8+4)». */
const stepsOf = (r: TaskRow) =>
  r.sessions && r.sessions.length > 1
    ? `${r.steps} (${r.sessions.map((s) => s.steps).join("+")})`
    : String(r.steps);

/** Нерешённый второй раз тоже виден: сдаться за два шага — не экономия. */
function repeatSummary(rows: TaskRow[]): Partial<SuiteSummary> {
  const repeat = rows.flatMap((r) => (r.category === "repeat" && r.sessions ? [r.sessions] : []));
  if (repeat.length === 0) return {};
  const first = repeat.filter((s) => s.length > 1);
  return {
    ...(first.length ? { repeat_first_steps: first.reduce((n, s) => n + (s[0]?.steps ?? 0), 0) } : {}),
    repeat_last_steps: repeat.reduce((n, s) => n + (s.at(-1)?.steps ?? 0), 0),
    repeat_last_solved: `${repeat.filter((s) => s.at(-1)?.pass).length} из ${repeat.length}`,
  };
}

function memorySummary(rows: TaskRow[]): Partial<SuiteSummary> {
  // K2 — только о чатах с известной правдой: в repeat-* записи не обязательны
  const all = rows.flatMap((r) => (r.category === "repeat" ? [] : (r.memory ?? [])));
  if (all.length === 0) return {};
  const m = sumMemory(all);
  return {
    memory_right: m.right,
    memory_wrong: m.wrong,
    memory_other: m.other,
    memory_found: `${m.found} из ${m.facts}`,
  };
}

function writeReports(summary: SuiteSummary, rows: TaskRow[], o: SuiteOptions): void {
  mkdirSync(o.resultsDir, { recursive: true });
  // имя собирается вручную: точки в «qwen3.8» не должны съедаться (BUG-005)
  const setPart = `${summary.set === "v1" ? "" : `${summary.set}-`}${summary.context_window ? `ctx${summary.context_window}-` : ""}${summary.compaction ? "" : "nocompact-"}${summary.explore ? "explore-" : ""}${o.memory === undefined || o.memory === (summary.set === "memory") ? "" : o.memory ? "mem-" : "nomem-"}${o.idealMemory ? "ideal-" : ""}${o.learn ? "review-" : ""}${o.tidy ? "cleaned-" : ""}`;
  const base = join(
    o.resultsDir,
    `harness-${setPart}${summary.model.replace(/\//g, "_")}-${summary.effort}-${o.stamp}`,
  );
  writeFileSync(`${base}.json`, JSON.stringify({ summary, rows }, null, 2));
  const byCat = new Map<string, boolean[]>();
  for (const r of rows) byCat.set(r.category, [...(byCat.get(r.category) ?? []), r.pass]);
  const md = [
    `# ${summary.model} · reasoning=${summary.effort} · набор ${summary.set} · harness=ts`,
    "",
    "| Метрика | Значение |",
    "|---|---|",
    ...Object.entries(summary).map(([k, v]) => `| ${k} | ${v} |`),
    "",
    "| Категория | Пройдено |",
    "|---|---|",
    ...[...byCat.entries()].sort().map(([c, v]) => `| ${c} | ${v.filter(Boolean).length}/${v.length} |`),
    "",
    "| Задача | ✓ | Шаги | Вызовы | Пик промпта | Субагенты / их пик | Сжатий (1/2) | Невалидные | Ремонты | Ошибки | Время, с | Причина провала |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.pass ? "✅" : "❌"} | ${stepsOf(r)} | ${r.tool_calls} | ${r.max_prompt_tokens} | ${r.subagents ? `${r.subagents} / ${r.subagent_max_prompt_tokens}` : "—"} | ${r.prunes}/${r.summaries} | ${r.invalid_calls} | ${r.repairs} | ${r.tool_errors} | ${r.wall_s} | ${r.failed_checks.join("; ").slice(0, 160).replace(/\|/g, "/")} |`,
    ),
  ];
  writeFileSync(`${base}.md`, `${md.join("\n")}\n`);
  o.io.out(
    `\nИтог: ${summary.passed}/${summary.tasks} · валидных вызовов ${summary.valid_call_rate} · ремонтов ${summary.repairs} · ${summary.wall_s} с\nОтчёт: ${base}.md\n`,
  );
}
