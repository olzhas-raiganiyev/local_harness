import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  type HarnessOptions,
  harnessHome,
  loadMemoryOptions,
  loadNudgeOptions,
  loadSkillsOptions,
  openHarness,
  withBuiltinSkills,
} from "@harness/core";
import { commonConfig, type Env, type Io, parseEffort, parsePositiveInt, UsageError } from "./config.js";
import { TerminalRenderer } from "./render.js";

export const RUN_HELP = `harness run "<задача>" [опции]

  --cwd <папка>        рабочая папка (по умолчанию текущая)
  --thread <id>        продолжить тред (история сохраняется в state.db)
  --model <ключ>       модель (по умолчанию — загруженная в LM Studio)
  --effort <уровень>   none | minimal | low | medium | high | xhigh
  --max-steps <n>      лимит шагов модели (по умолчанию 25)
  --mode <build|plan>  режим агента: plan — только изучить и спланировать (без записи файлов;
                       bash в CLI недоступен — его некому одобрить); build — обычная работа
  --plan               то же, что --mode plan
  --worktree           новый тред в своём git worktree и ветке harness/… (основная папка не меняется);
                       слить или удалить — из desktop (кнопки треда) или git вручную
  --base-url <url>     сервер модели (или HARNESS_BASE_URL, или baseUrl в config.json)
  --db <путь>          база сессий (по умолчанию $HARNESS_HOME/state.db)
  --json               события JSONL в stdout вместо текста

Коды выхода: 0 — готово, 1 — ошибка хода, 2 — неверный вызов, 130 — прервано (Ctrl+C).`;

export interface RunDeps {
  io: Io;
  env: Env;
  cwd: string;
  /** Подмена частей харнесса (тесты). */
  harness?: Partial<HarnessOptions>;
  /** Регистрация обработчика Ctrl+C; возвращает функцию отписки. */
  onInterrupt?: (handler: () => void) => () => void;
}

export async function runCommand(argv: string[], deps: RunDeps): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      cwd: { type: "string" },
      thread: { type: "string" },
      model: { type: "string" },
      effort: { type: "string" },
      "max-steps": { type: "string" },
      "base-url": { type: "string" },
      db: { type: "string" },
      json: { type: "boolean" },
      mode: { type: "string" },
      plan: { type: "boolean" },
      worktree: { type: "boolean" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) {
    deps.io.out(`${RUN_HELP}\n`);
    return 0;
  }
  const text = positionals.join(" ").trim();
  if (!text) throw new UsageError('Нужна задача: harness run "что сделать"');
  const effort = parseEffort(values.effort);
  const mode = values.plan ? "plan" : (values.mode ?? undefined);
  if (mode !== undefined && mode !== "build" && mode !== "plan")
    throw new UsageError("--mode: build или plan");
  const maxSteps = parsePositiveInt("max-steps", values["max-steps"]);
  const cfg = commonConfig(values, deps.env);
  const cwd = resolve(deps.cwd, values.cwd ?? ".");

  const home = harnessHome(deps.env as NodeJS.ProcessEnv);
  const memory = loadMemoryOptions(home);
  const h = await openHarness({
    ...cfg,
    ...(values.model ? { model: values.model } : {}),
    ...(effort ? { reasoningEffort: effort } : {}),
    ...(maxSteps ? { maxSteps } : {}),
    memory,
    sessionSearch: memory !== false,
    skills: withBuiltinSkills(loadSkillsOptions(home)),
    nudges: loadNudgeOptions(home),
    ...deps.harness,
  });
  const { io } = deps;
  let turnId: string | undefined;
  let spent = "";
  const renderer = new TerminalRenderer(io, () => turnId);
  const offEvents = h.store.subscribe((e) => {
    if (e.type === "turn/completed" && e.turnId === turnId) {
      if (e.usage) spent = ` · токены: ${e.usage.read} прочитано, ${e.usage.written} написано`;
      if (e.limit) spent += ` · закончились шаги: ${e.limit}`;
    }
    if (values.json) {
      if (!turnId || ("turnId" in e && e.turnId === turnId) || ("item" in e && e.item.turnId === turnId)) {
        io.out(`${JSON.stringify(e)}\n`);
      }
    } else renderer.event(e);
  });
  const offDeltas = h.runner.onDelta((d) => {
    if (!values.json) renderer.delta(d);
  });

  try {
    h.runner.start();
    let threadId = values.thread;
    if (threadId) {
      const t = h.store.getThread(threadId);
      if (!t) throw new UsageError(`Тред ${threadId} не найден в ${cfg.dbPath}`);
      if (mode && (t.mode ?? "build") !== mode) h.store.setThreadMode(threadId, mode);
    } else {
      const worktree = values.worktree ? await h.worktrees.create(cwd, text.slice(0, 40)) : undefined;
      threadId = h.store.createThread({
        cwd: worktree ? h.worktrees.cwdOf(worktree) : cwd,
        model: h.model,
        title: text.slice(0, 80),
        ...(mode ? { mode } : {}),
        ...(worktree ? { worktree } : {}),
      }).id;
      if (worktree && !values.json) io.err(`worktree: ${worktree.path} · ветка ${worktree.branch}\n`);
    }
    const shownMode = h.store.getThread(threadId)?.mode ?? "build";
    if (!values.json) io.err(`${h.model} · reasoning=${h.reasoningEffort} · режим ${shownMode} · ${cwd}\n`);

    let interrupts = 0;
    const tid = threadId;
    const offInt = deps.onInterrupt?.(() => {
      interrupts++;
      if (interrupts === 1) {
        io.err("\n⏹  прерываю ход (ещё раз Ctrl+C — выйти сразу)\n");
        h.runner.interrupt(tid);
      }
    });
    turnId = h.runner.submit(threadId, { text }).turnId;
    await h.runner.idle();
    offInt?.();
    renderer.finish();

    const turn = h.store.getTurn(turnId);
    if (!values.json)
      io.err(`\n[${turn?.status}] тред ${threadId}${spent}${turn?.error ? ` · ${turn.error}` : ""}\n`);
    if (turn?.status === "completed") return 0;
    if (turn?.status === "interrupted") return 130;
    return 1;
  } finally {
    offEvents();
    offDeltas();
    await h.close();
  }
}
