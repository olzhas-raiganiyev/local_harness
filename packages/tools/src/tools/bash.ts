import { z } from "zod";
import { defineTool } from "../define.js";
import { runCommand } from "../exec.js";
import { networkNote } from "../network.js";

const MAX_TIMEOUT_MS = 600_000;

export const bash = defineTool({
  name: "bash",
  description:
    "Выполнить команду bash в рабочей папке. Песочница: сеть закрыта, запись только в рабочую папку. " +
    "Каждый вызов — новый shell (cd между вызовами не сохраняется). Файлы читай read_file, ищи grep/glob. " +
    'Пример: {"command": "python3 -m pytest -q"}. Пример с таймаутом: {"command": "npm test", "timeout_ms": 300000}',
  params: z
    .object({
      command: z.string().min(1).describe("Команда bash"),
      timeout_ms: z
        .number()
        .int()
        .min(1000)
        .max(MAX_TIMEOUT_MS)
        .optional()
        .describe("Таймаут, мс (по умолчанию 120000)"),
    })
    .strict(),
  example: { command: "ls -la" },
  async run(args, env) {
    const timeout = args.timeout_ms ?? env.bashTimeoutMs;
    const r = await runCommand({
      command: args.command,
      cwd: env.ws.root,
      sandbox: env.sandbox,
      timeoutMs: timeout,
      tempKey: env.threadId,
      ...(env.documentsEnv ? { documentsEnv: env.documentsEnv } : {}),
      ...(env.readAllow ? { readAllow: env.readAllow } : {}),
      signal: env.signal,
      onOutput: env.onOutput,
    });
    const head = r.timedOut
      ? `exit=${r.code} (прервано по таймауту ${Math.round(timeout / 1000)} с)`
      : `exit=${r.code}`;
    const tail = r.dropped ? `\n… [ещё ${r.dropped} символов вывода не сохранено]` : "";
    // без песочницы сеть не закрыта: ошибка — настоящая
    const note = env.sandbox.kind === "none" ? "" : networkNote(args.command, r, env.web === true);
    return {
      content: `${head}\n${r.output}${tail}`.trimEnd() + note,
      metadata: {
        exitCode: r.code,
        durationMs: r.durationMs,
        timedOut: r.timedOut,
        aborted: r.aborted,
        sandbox: env.sandbox.kind,
      },
    };
  },
});
