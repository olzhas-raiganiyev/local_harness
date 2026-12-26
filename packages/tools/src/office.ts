import { randomUUID } from "node:crypto";
import { existsSync, rmSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { shellQuote } from "./documents.js";
import { type CommandResult, runCommand } from "./exec.js";
import type { Sandbox } from "./sandbox.js";
import { agentTemp } from "./temp.js";
import { ToolError } from "./types.js";

/** Чужой документ в своей временной папке внутри песочницы (D-073): просмотр агентом и вкладки (D-093). */
const SOFFICE = "/Applications/LibreOffice.app/Contents/MacOS/soffice";
const COPY_MS = 30_000;
const CONVERT_MS = 120_000;

export interface SandboxedCopy {
  /** Временная папка: ни агент, ни другой документ в неё не попадут. */
  dir: string;
  /** Копия документа в ней. */
  source: string;
  run(command: string, timeoutMs: number, readAllow?: string[]): Promise<CommandResult>;
}

export async function withCopy<T>(
  path: string,
  o: { shown: string; sandbox: Sandbox; signal: AbortSignal; read: string[] },
  work: (c: SandboxedCopy) => Promise<T>,
): Promise<T> {
  const key = `view:${randomUUID()}`;
  const temp = agentTemp(key);
  const source = join(temp.temp, `source${extname(path).toLowerCase()}`);
  const run: SandboxedCopy["run"] = async (command, timeoutMs, readAllow = []) => {
    const r = await runCommand({
      command,
      cwd: temp.temp,
      sandbox: o.sandbox,
      timeoutMs,
      tempKey: key,
      signal: o.signal,
      readAllow,
    });
    o.signal.throwIfAborted();
    return r;
  };
  try {
    // копию делает песочница: подменённая ссылка на чужой файл не откроется
    const copied = await run(`/bin/cp ${shellQuote(path)} ${shellQuote(source)}`, COPY_MS, o.read);
    if (copied.code !== 0) throw new ToolError(`Не удалось открыть ${o.shown}.`);
    return await work({ dir: temp.temp, source, run });
  } finally {
    rmSync(temp.temp, { recursive: true, force: true });
    rmSync(temp.cache, { recursive: true, force: true });
  }
}

/** Где LibreOffice; `null` — его нет. */
export const findSoffice = (set?: string | null): string | null =>
  set === undefined ? (existsSync(SOFFICE) ? SOFFICE : null) : set;

/** Перевести копию через LibreOffice; null — он не справился. */
export async function convertOffice(
  c: SandboxedCopy,
  soffice: string,
  to: "pdf" | "xlsx",
): Promise<string | null> {
  // таблица → таблица: рядом с исходной нельзя, имя то же самое
  const out = to === "pdf" ? "" : "/out";
  // сокет LibreOffice — в текущей (своей) папке: /tmp закрыт, а полный путь длиннее предела в 104 байта (BUG-031)
  await c.run(
    `HOME="$TMPDIR" OSL_SOCKET_PATH=. ${shellQuote(soffice)} -env:UserInstallation="file://$TMPDIR/profile" --headless --norestore --convert-to ${to} --outdir "$TMPDIR${out}" ${shellQuote(c.source)}`,
    CONVERT_MS,
    [soffice.includes(".app/") ? soffice.replace(/\.app\/.*$/, ".app") : dirname(soffice)],
  );
  const made = join(c.dir, out, `source.${to}`);
  return existsSync(made) ? made : null;
}
