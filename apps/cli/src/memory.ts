import { existsSync } from "node:fs";
import { basename, join } from "node:path";
import { parseArgs } from "node:util";
import { harnessHome, type MemoryLedgerEntry, MemoryStore, SessionStore } from "@harness/core";
import { commonConfig, type Env, type Io, UsageError } from "./config.js";

export const MEMORY_HELP = `harness memory [команда]   — память агента ($HARNESS_HOME/memory)

  harness memory              показать записи
  harness memory log          журнал правок: номер, время, что изменилось, тред
  harness memory revert <n>   вернуть память к состоянию после правки n (0 — до первой правки);
                              откат тоже попадает в журнал, его можно откатить`;

const ACTIONS: Record<MemoryLedgerEntry["action"], string> = {
  add: "добавлено",
  replace: "заменено",
  remove: "удалено",
  edit: "правка во вкладке",
  external: "правка вручную",
  revert: "откат",
  undo: "отмена",
  archive: "в архив",
};

function describe(e: MemoryLedgerEntry): string {
  if (e.action === "revert") return `к правке ${e.revertTo}`;
  if (e.action === "undo") return `правки ${e.revertTo}`;
  if (e.action === "replace") return `«${e.entryBefore}» → «${e.entryAfter}»`;
  const text = e.entryAfter ?? e.entryBefore;
  return text ? `«${text}»` : "";
}

export async function memoryCommand(argv: string[], deps: { io: Io; env: Env }): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { db: { type: "string" }, help: { type: "boolean", short: "h" } },
  });
  const { io } = deps;
  if (values.help) {
    io.out(`${MEMORY_HELP}\n`);
    return 0;
  }
  const [cmd = "show", arg, ...extra] = positionals;
  if (extra.length || (arg !== undefined && cmd !== "revert")) throw new UsageError("Лишние аргументы");
  const dir = join(harnessHome(deps.env as NodeJS.ProcessEnv), "memory");
  if (cmd === "show") {
    for (const f of new MemoryStore({ dir }).readAll())
      io.out(
        `${basename(f.path)} · ${f.title} · ${f.used}/${f.limit} симв.\n${f.entries.map((e) => `  - ${e}\n`).join("") || "  (пусто)\n"}`,
      );
    return 0;
  }
  if (cmd !== "log" && cmd !== "revert") throw new UsageError(`Неизвестная команда memory ${cmd}`);
  const to = cmd === "revert" ? Number(arg) : 0;
  if (cmd === "revert" && (!arg || !Number.isInteger(to) || to < 0))
    throw new UsageError("Нужен номер правки: harness memory revert <n> (номера — в harness memory log)");

  const { dbPath } = commonConfig(values, deps.env);
  // не создаём пустую базу ради просмотра
  if (!existsSync(dbPath)) {
    io.out("Журнал памяти пуст.\n");
    return cmd === "log" ? 0 : 1;
  }
  const store = new SessionStore({ path: dbPath });
  try {
    const memory = new MemoryStore({ dir }, store);
    if (cmd === "log") {
      const log = memory.log();
      if (!log.length) io.out("Журнал памяти пуст.\n");
      for (const e of log)
        io.out(
          `${String(e.id).padStart(4)}  ${new Date(e.at).toLocaleString("ru-RU")}  ${basename(e.path)}  ${ACTIONS[e.action]} ${describe(e)}${e.threadId ? `  [${e.threadId}]` : ""}${e.quote ? `\n      из слов: «${e.quote.replace(/\s+/g, " ").slice(0, 200)}»` : ""}${e.why ? `\n      уборка: ${e.why}` : ""}\n`,
        );
      return 0;
    }
    let changed: string[];
    try {
      changed = memory.revertTo(to);
    } catch (e) {
      io.err(`${(e as Error).message}\n`);
      return 1;
    }
    io.out(
      changed.length
        ? `Память возвращена к правке ${to}: ${changed.map((p) => basename(p)).join(", ")}\n`
        : "Память уже в этом состоянии.\n",
    );
    return 0;
  } finally {
    store.close();
  }
}
