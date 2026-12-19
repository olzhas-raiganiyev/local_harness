import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** Каталог состояния харнесса: $HARNESS_HOME или ~/.harness. */
export function harnessHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HARNESS_HOME ?? join(homedir(), ".harness");
}

/** Проверка рантайма: node:sqlite доступен и собран с FTS5 (D-015). */
export function checkSqliteRuntime(): { sqlite: string; fts5: boolean } {
  const db = new DatabaseSync(":memory:");
  try {
    const row = db.prepare("SELECT sqlite_version() AS v").get() as { v: string };
    db.exec("CREATE VIRTUAL TABLE t USING fts5(body)");
    return { sqlite: row.v, fts5: true };
  } finally {
    db.close();
  }
}
