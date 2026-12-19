import { checkSqliteRuntime } from "@harness/core";
import { PROTOCOL_VERSION } from "@harness/protocol";

export const CLI_VERSION = "0.0.0";

export function versionInfo(): string {
  const { sqlite } = checkSqliteRuntime();
  return `harness ${CLI_VERSION} · protocol ${PROTOCOL_VERSION} · node ${process.versions.node} · sqlite ${sqlite}`;
}
