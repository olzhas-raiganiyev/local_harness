import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export type {
  ChatRequest,
  ChatResult,
  ModelClient,
  ModelProfile,
  ReasoningEffort,
  StreamEvent,
} from "@harness/model";
export {
  CORE_TOOL_NAMES,
  defaultSandbox,
  documentsEnvState,
  documentsProject,
  ENV_MARK,
  type EnvState,
  envPython,
  findFfmpeg,
  lockHash,
  noSandbox,
  runCommand,
  type Sandbox,
  whisperModel,
} from "@harness/tools";
export * from "./attachments.js";
export * from "./harness.js";
export * from "./history.js";
export * from "./ids.js";
export * from "./instructions.js";
export * from "./journal.js";
export * from "./learn.js";
export type { MemoryLedger } from "./ledger-file.js";
export * from "./memory.js";
export * from "./memory-scan.js";
export * from "./models.js";
export * from "./modes.js";
export * from "./nudges.js";
export * from "./redact.js";
export * from "./runner.js";
export * from "./server/browser-broker.js";
export * from "./server/daemon.js";
export * from "./server/rpc-server.js";
export * from "./server/ws.js";
export * from "./session-search.js";
export * from "./skills.js";
export * from "./snapshots.js";
export { SCHEMA_VERSION } from "./store/migrations.js";
export * from "./store/store.js";
export * from "./subagents.js";
export * from "./tool-host.js";
export * from "./web.js";
export * from "./worktrees.js";

/** Каталог состояния харнесса: $HARNESS_HOME или ~/.harness. */
export function harnessHome(env: NodeJS.ProcessEnv = process.env): string {
  return env.HARNESS_HOME ?? join(homedir(), ".harness");
}

/** Путь к базе сессий внутри каталога состояния. */
export function statePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(harnessHome(env), "state.db");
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
