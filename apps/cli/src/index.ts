import { checkSqliteRuntime } from "@harness/core";
import { PROTOCOL_VERSION } from "@harness/protocol";

export const CLI_VERSION = "0.0.0";

export function versionInfo(): string {
  const { sqlite } = checkSqliteRuntime();
  return `harness ${CLI_VERSION} · protocol ${PROTOCOL_VERSION} · node ${process.versions.node} · sqlite ${sqlite}`;
}

export { commonConfig, DEFAULT_BASE_URL, type Io, UsageError } from "./config.js";
export { daemonCommand } from "./daemon.js";
export { EVAL_SYSTEM_PROMPT, evalCommand } from "./eval.js";
export { runCommand } from "./run.js";
