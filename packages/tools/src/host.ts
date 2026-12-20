import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ApprovalAction } from "@harness/protocol";
import { describeIssues, type ToolDef, toolSchema } from "./define.js";
import { defaultSandbox, type Sandbox } from "./sandbox.js";
import { bash } from "./tools/bash.js";
import { editFile } from "./tools/edit-file.js";
import { glob } from "./tools/glob.js";
import { grep } from "./tools/grep.js";
import { listDir } from "./tools/list-dir.js";
import { readFile } from "./tools/read-file.js";
import { todo } from "./tools/todo.js";
import { writeFile as writeFileTool } from "./tools/write-file.js";
import { DEFAULT_OUTPUT_LIMIT, truncateToFit } from "./truncate.js";
import {
  type ToolContext,
  ToolError,
  type ToolHostLike,
  type ToolInvocation,
  type ToolOutcome,
} from "./types.js";
import { Workspace } from "./workspace.js";

/** Фиксированный порядок: меняется порядок — ломается кэш префикса (ARCHITECTURE §6). */
export const CORE_TOOLS: readonly ToolDef[] = [
  readFile,
  writeFileTool,
  editFile,
  listDir,
  glob,
  grep,
  bash,
  todo,
] as unknown as readonly ToolDef[];

export const CORE_TOOL_NAMES = CORE_TOOLS.map((t) => t.name);

export interface ToolHostOptions {
  /** Песочница для bash; по умолчанию Seatbelt на macOS. */
  sandbox?: Sandbox;
  /** Лимит символов результата для модели (с учётом подсказок). */
  outputLimit?: number;
  /** Куда сбрасывать полный вывод, если он обрезан; read_file может читать оттуда. */
  spillDir?: string;
  /** Подмножество инструментов (порядок всё равно фиксированный). */
  enabled?: string[];
  bashTimeoutMs?: number;
  /** Хук одобрений; правила allow/ask/deny — P2-04. */
  approval?: (call: ToolInvocation, ctx: Omit<ToolContext, "onOutput">) => ApprovalAction | null;
}

/** Набор ядровых инструментов в форме `ToolHost` для `@harness/core`. */
export function createToolHost(opts: ToolHostOptions = {}): ToolHostLike {
  const enabled = opts.enabled ? new Set(opts.enabled) : null;
  const defs = CORE_TOOLS.filter((d) => !enabled || enabled.has(d.name));
  const byName = new Map(defs.map((d) => [d.name, d]));
  const schemas = defs.map(toolSchema);
  const sandbox = opts.sandbox ?? defaultSandbox();
  const limit = opts.outputLimit ?? DEFAULT_OUTPUT_LIMIT;
  const bashTimeoutMs = opts.bashTimeoutMs ?? 120_000;

  const host: ToolHostLike = {
    schemas: () => schemas,
    async execute(call, ctx) {
      const def = byName.get(call.name);
      if (!def) {
        return {
          content: `Нет инструмента «${call.name}». Доступны: ${[...byName.keys()].join(", ")}.`,
          isError: true,
          metadata: { invalidArgs: true },
        };
      }
      const parsed = def.params.safeParse(call.args);
      if (!parsed.success) {
        return { content: describeIssues(def, parsed.error), isError: true, metadata: { invalidArgs: true } };
      }
      let outcome: ToolOutcome;
      try {
        const ws = await Workspace.open(ctx.cwd, opts.spillDir ? [opts.spillDir] : []);
        outcome = await def.run(parsed.data, { ...ctx, ws, sandbox, bashTimeoutMs });
      } catch (e) {
        if (ctx.signal.aborted) throw e;
        if (e instanceof ToolError) return { content: e.message, isError: true };
        const err = e as NodeJS.ErrnoException;
        const code = err.code === "EACCES" || err.code === "EPERM" ? " (нет прав)" : "";
        return { content: `Ошибка ${call.name}${code}: ${err.message}`, isError: true };
      }
      return { ...outcome, content: await fit(outcome.content, call, limit, opts.spillDir) };
    },
  };
  if (opts.approval) host.approval = opts.approval;
  return host;
}

/** Обрезка голова + хвост; полный текст — в файл, путь — модели (OpenCode tools.md). */
async function fit(content: string, call: ToolInvocation, limit: number, spillDir?: string): Promise<string> {
  if (content.length <= limit) return content;
  if (!spillDir) return truncateToFit(content, limit);
  await mkdir(spillDir, { recursive: true });
  const file = join(
    spillDir,
    `${call.name}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}.txt`,
  );
  await writeFile(file, content, "utf8");
  return truncateToFit(content, limit, `\n[полный вывод: ${file} — читай read_file с offset]`);
}
