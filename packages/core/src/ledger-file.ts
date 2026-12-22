import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MemoryChange, SessionStore } from "./store/store.js";

/** Журнал памяти и навыков: таблица memory_ledger в state.db. */
export type MemoryLedger = Pick<
  SessionStore,
  | "transaction"
  | "addMemoryChange"
  | "getMemoryChange"
  | "lastMemoryChange"
  | "firstMemoryChangeAfter"
  | "memoryLog"
>;

export function readRaw(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw e;
  }
}

/** Файл правили руками после последней записи журнала — отметить, чтобы откат не потерял правку. */
function noteExternal(ledger: MemoryLedger | undefined, path: string): string | null {
  const now = readRaw(path);
  const last = ledger?.lastMemoryChange(path);
  if (last && last.after !== now)
    ledger?.addMemoryChange({ path, action: "external", source: "external", before: last.after, after: now });
  return now;
}

/**
 * Записать файл целиком (null — удалить) вместе со строкой журнала. Вызывать внутри транзакции журнала:
 * сначала строка, потом файл — файл не записался, значит, и строки нет. Процесс упал между файлом и
 * COMMIT — следующая запись увидит расхождение и отметит его external.
 */
export function writeLedgered(
  ledger: MemoryLedger | undefined,
  path: string,
  content: string | null,
  info: Omit<MemoryChange, "path" | "before" | "after">,
): number | undefined {
  const id = ledger?.addMemoryChange({ ...info, path, before: noteExternal(ledger, path), after: content });
  if (content === null) {
    rmSync(path, { force: true });
    return id;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${randomBytes(4).toString("hex")}.tmp`;
  try {
    writeFileSync(tmp, content, { mode: 0o600 });
    renameSync(tmp, path);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  return id;
}
