import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { MemoryChange, MemoryLedgerEntry, SessionStore } from "./store/store.js";

/** Журнал памяти и навыков: таблица memory_ledger в state.db. */
export type MemoryLedger = Pick<
  SessionStore,
  | "transaction"
  | "addMemoryChange"
  | "getMemoryChange"
  | "lastMemoryChange"
  | "firstMemoryChangeAfter"
  | "memoryLog"
  | "memoryLogIn"
  | "isMemoryChangeUndone"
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

/**
 * Отменить одну правку (P3-07). После неё файл не меняли — возвращаем прежний текст байт в байт;
 * меняли — `inverse` убирает только её, null — уже нельзя. Отмена — тоже строка журнала.
 */
export function undoChange(
  ledger: MemoryLedger,
  id: number,
  owns: (path: string) => boolean,
  inverse: (entry: MemoryLedgerEntry, now: string | null) => string | null,
): string {
  return ledger.transaction(() => {
    const e = ledger.getMemoryChange(id);
    if (!e || !owns(e.path)) throw new Error(`В журнале нет правки ${id}`);
    if (ledger.isMemoryChangeUndone(id)) throw new Error("Эта правка уже отменена");
    const now = readRaw(e.path);
    const next = now === e.after ? e.before : inverse(e, now);
    if (now !== e.after && next === null)
      throw new Error("Эту запись потом изменили — отменить её отдельно нельзя. Поправь вручную.");
    writeLedgered(ledger, e.path, next, {
      action: "undo",
      source: "user",
      revertTo: id,
      ...(e.entryAfter !== undefined ? { entryBefore: e.entryAfter } : {}),
      ...(e.entryBefore !== undefined ? { entryAfter: e.entryBefore } : {}),
    });
    return e.path;
  });
}
