import { glob as fsGlob, stat } from "node:fs/promises";
import { basename, isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";
import { defineTool } from "../define.js";
import { ToolError } from "../types.js";

const MAX_RESULTS = 200;
const SKIP = new Set(["node_modules", ".git", ".venv", "__pycache__", "dist", ".turbo"]);

export const glob = defineTool({
  name: "glob",
  description:
    "Найти файлы по маске (рекурсивно, ** — любые папки). Пропускает node_modules, .git, .venv, dist. " +
    'Пример: {"pattern": "**/*.py"}. Пример в подпапке: {"pattern": "*.test.ts", "path": "/ws/src"}',
  params: z
    .object({
      pattern: z.string().min(1).describe("Маска, например **/*.ts"),
      path: z.string().optional().describe("Папка поиска, по умолчанию рабочая"),
    })
    .strict(),
  example: { pattern: "**/*.py" },
  async run(args, env) {
    const base = await env.ws.resolve(args.path ?? env.ws.root, "read");
    let pattern = args.pattern;
    if (isAbsolute(pattern)) {
      const rel = relative(base, pattern);
      if (rel.startsWith("..")) throw new ToolError(`Маска вне папки поиска: ${pattern}`);
      pattern = rel;
    }
    const hits: string[] = [];
    for await (const p of fsGlob(pattern, {
      cwd: base,
      exclude: (name) => SKIP.has(basename(String(name))),
    })) {
      const abs = resolve(base, String(p));
      const st = await stat(abs).catch(() => null);
      if (st?.isFile()) hits.push(env.ws.show(abs));
      if (hits.length > MAX_RESULTS * 5) break;
    }
    hits.sort();
    const more = hits.length > MAX_RESULTS ? `\n… ещё ${hits.length - MAX_RESULTS}, уточни маску` : "";
    return {
      content: hits.length ? hits.slice(0, MAX_RESULTS).join("\n") + more : "(ничего не найдено)",
      metadata: { count: hits.length },
    };
  },
});
