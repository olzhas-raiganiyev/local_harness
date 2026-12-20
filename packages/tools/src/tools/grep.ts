import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { z } from "zod";
import { defineTool } from "../define.js";
import { ToolError } from "../types.js";

const MAX_LINES = 300;
const RG_CANDIDATES = ["/opt/homebrew/bin/rg", "/usr/local/bin/rg", "/usr/bin/rg"];
const SKIP_DIRS = ["node_modules", ".git", ".venv", "__pycache__", "dist", ".turbo"];

/**
 * ripgrep, если установлен (быстрее, учитывает .gitignore); иначе системный grep -rE.
 * Ищем по абсолютным путям, а не через PATH: в shell `rg` бывает функцией, а не программой (BUG-009).
 */
export function findRipgrep(): string | null {
  return RG_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

interface Run {
  code: number;
  out: string;
  err: string;
}

function exec(file: string, args: string[], cwd: string, signal: AbortSignal): Promise<Run> {
  return new Promise((resolve, reject) => {
    execFile(
      file,
      args,
      { cwd, signal, timeout: 30_000, maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (error && error.name === "AbortError") {
          reject(error);
          return;
        }
        if (error && (error as NodeJS.ErrnoException).code === "ENOENT") {
          reject(new ToolError(`Не найдена программа поиска ${file}`));
          return;
        }
        const code = typeof error?.code === "number" ? error.code : error ? 2 : 0;
        resolve({ code, out: stdout, err: stderr });
      },
    );
  });
}

export const grep = defineTool({
  name: "grep",
  description:
    "Искать регулярное выражение в содержимом файлов (рекурсивно, без node_modules/.git). Вывод: путь:строка:текст. " +
    'Пример: {"pattern": "def main"}. Пример с фильтром: {"pattern": "TODO", "path": "/ws/src", "include": "*.ts", "ignore_case": true}',
  params: z
    .object({
      pattern: z.string().min(1).describe("Регулярное выражение"),
      path: z.string().optional().describe("Файл или папка, по умолчанию рабочая"),
      include: z.string().optional().describe("Маска файлов, например *.py"),
      ignore_case: z.boolean().optional().describe("Без учёта регистра"),
    })
    .strict(),
  example: { pattern: "def main", path: "/ws" },
  async run(args, env) {
    const target = await env.ws.resolve(args.path ?? env.ws.root, "read");
    const rg = findRipgrep();
    let r: Run;
    if (rg) {
      const a = ["-n", "--no-heading", "--color", "never", "--max-columns", "300", "--max-columns-preview"];
      if (args.ignore_case) a.push("-i");
      if (args.include) a.push("-g", args.include);
      for (const d of SKIP_DIRS) a.push("-g", `!${d}`);
      a.push("-e", args.pattern, "--", target);
      r = await exec(rg, a, env.ws.root, env.signal);
    } else {
      const a = ["-rnIE", "--color=never"];
      if (args.ignore_case) a.push("-i");
      if (args.include) a.push(`--include=${args.include}`);
      for (const d of SKIP_DIRS) a.push(`--exclude-dir=${d}`);
      a.push("-e", args.pattern, "--", target);
      r = await exec("/usr/bin/grep", a, env.ws.root, env.signal);
    }
    if (r.code === 1)
      return { content: "(совпадений нет)", metadata: { matches: 0, engine: rg ? "rg" : "grep" } };
    if (r.code !== 0)
      throw new ToolError(`grep: ${r.err.trim() || `код ${r.code}`}. Проверь регулярное выражение.`);
    const root = env.ws.root;
    const lines = r.out
      .split("\n")
      .filter(Boolean)
      .map((l) => (l.startsWith(root) ? env.ws.show(root) + l.slice(root.length) : l))
      .map((l) => (l.length > 400 ? `${l.slice(0, 400)}…` : l))
      .sort();
    const more =
      lines.length > MAX_LINES ? `\n… ещё ${lines.length - MAX_LINES} совпадений, сузь запрос` : "";
    return {
      content: lines.slice(0, MAX_LINES).join("\n") + more,
      metadata: { matches: lines.length, engine: rg ? "rg" : "grep" },
    };
  },
});
