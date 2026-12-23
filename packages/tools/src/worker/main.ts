/**
 * Воркер файловых инструментов (P2-04, D-043). Запускается под `sandbox-exec` с профилем папки
 * (`seatbeltWorkerProfile`): запись вне рабочей папки отклоняет ОС. Протокол — JSON-строки по
 * stdin/stdout: запрос `{id, name, args, cwd, readRoots}` → ответ `{id, outcome}` или `{id, error}`.
 * Закрылся stdin — родителя нет, выходим.
 */
import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { noSandbox } from "../sandbox.js";
import { ToolError } from "../types.js";
import { Workspace } from "../workspace.js";
import { FILE_TOOLS } from "./file-tools.js";

interface Request {
  id: number;
  name: string;
  args: Record<string, unknown>;
  cwd: string;
  readRoots?: string[];
  documentsEnv?: string;
  vision?: boolean;
  /** Только при HARNESS_WORKER_PROBE=1 (тесты K3): запись в обход проверок путей. */
  probe?: { write: string };
}

const byName = new Map(FILE_TOOLS.map((d) => [d.name, d]));
const probeEnabled = process.env.HARNESS_WORKER_PROBE === "1";

function send(msg: unknown): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

async function handle(req: Request): Promise<void> {
  if (req.probe) {
    if (!probeEnabled) return send({ id: req.id, error: { message: "probe выключен", tool: true } });
    try {
      writeFileSync(req.probe.write, "probe");
      return send({ id: req.id, outcome: { content: "written" } });
    } catch (e) {
      const err = e as NodeJS.ErrnoException;
      return send({ id: req.id, error: { message: err.message, code: err.code ?? "" } });
    }
  }
  const def = byName.get(req.name);
  if (!def)
    return send({ id: req.id, error: { message: `Нет файлового инструмента ${req.name}`, tool: true } });
  try {
    const ws = await Workspace.open(req.cwd, req.readRoots ?? []);
    const outcome = await def.run(req.args as never, {
      threadId: "",
      turnId: "",
      cwd: req.cwd,
      signal: new AbortController().signal,
      onOutput: () => {},
      ws,
      sandbox: noSandbox,
      bashTimeoutMs: 0,
      ...(req.documentsEnv ? { documentsEnv: req.documentsEnv } : {}),
      ...(req.vision !== undefined ? { vision: req.vision } : {}),
    });
    send({ id: req.id, outcome });
  } catch (e) {
    const err = e as NodeJS.ErrnoException;
    send({
      id: req.id,
      error: { message: err.message, tool: e instanceof ToolError, code: err.code ?? "" },
    });
  }
}

const rl = createInterface({ input: process.stdin });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let req: Request;
  try {
    req = JSON.parse(line) as Request;
  } catch {
    return;
  }
  void handle(req);
});
rl.on("close", () => process.exit(0));
