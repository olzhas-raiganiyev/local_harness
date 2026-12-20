import { spawn } from "node:child_process";
import { homedir, tmpdir } from "node:os";
import { z } from "zod";
import { defineTool } from "../define.js";

const MAX_CAPTURE = 2 * 1024 * 1024;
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
    const { file, args: argv } = env.sandbox.wrap(args.command, env.ws.root);
    const started = Date.now();
    const child = spawn(file, argv, {
      cwd: env.ws.root,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
        HOME: homedir(),
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        TMPDIR: process.env.TMPDIR ?? tmpdir(),
        PYTHONDONTWRITEBYTECODE: "1",
        TERM: "dumb",
        NO_COLOR: "1",
      },
    });
    let out = "";
    let dropped = 0;
    const onData = (b: Buffer) => {
      const s = b.toString("utf8");
      env.onOutput(s);
      if (out.length < MAX_CAPTURE) out += s;
      else dropped += s.length;
    };
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);

    let timedOut = false;
    let aborted = false;
    // detached → своя группа процессов: убиваем всё дерево, а не только bash
    const killTree = () => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // уже завершился
      }
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTree();
    }, timeout);
    const onAbort = () => {
      aborted = true;
      killTree();
    };
    env.signal.addEventListener("abort", onAbort, { once: true });

    const code = await new Promise<number>((resolve) => {
      child.on("error", (e) => {
        out += `\nне удалось запустить: ${e.message}`;
        resolve(127);
      });
      child.on("close", (c, sig) => resolve(c ?? (sig ? 128 + signalNumber(sig) : 1)));
    });
    clearTimeout(timer);
    env.signal.removeEventListener("abort", onAbort);

    const ms = Date.now() - started;
    const head = timedOut
      ? `exit=${code} (прервано по таймауту ${Math.round(timeout / 1000)} с)`
      : `exit=${code}`;
    const tail = dropped ? `\n… [ещё ${dropped} символов вывода не сохранено]` : "";
    return {
      content: `${head}\n${out}${tail}`.trimEnd(),
      metadata: { exitCode: code, durationMs: ms, timedOut, aborted, sandbox: env.sandbox.kind },
    };
  },
});

function signalNumber(sig: NodeJS.Signals): number {
  return sig === "SIGKILL" ? 9 : sig === "SIGTERM" ? 15 : sig === "SIGINT" ? 2 : 1;
}
