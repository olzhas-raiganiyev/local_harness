import { readFileSync } from "node:fs";
import { join } from "node:path";
import { harnessHome, statePath } from "@harness/core";

/**
 * LM Studio по умолчанию слушает :1234; свой порт — через --base-url, HARNESS_BASE_URL (D-012)
 * или поле `baseUrl` в $HARNESS_HOME/config.json: приложение из Dock не видит переменных
 * окружения терминала (D-059).
 */
export const DEFAULT_BASE_URL = "http://localhost:1234/v1";

/** `baseUrl` из глобального config.json; битый файл или не строка — как будто нет. */
export function configBaseUrl(env: Env): string | undefined {
  try {
    const v: unknown = JSON.parse(
      readFileSync(join(harnessHome(env as NodeJS.ProcessEnv), "config.json"), "utf8"),
    );
    const url = v && typeof v === "object" ? (v as { baseUrl?: unknown }).baseUrl : undefined;
    return typeof url === "string" && url.trim() ? url.trim() : undefined;
  } catch {
    return undefined;
  }
}

export interface Env {
  [key: string]: string | undefined;
}

export interface CommonConfig {
  baseUrl: string;
  apiKey?: string;
  dbPath: string;
}

export function commonConfig(flags: { "base-url"?: string; db?: string }, env: Env): CommonConfig {
  const apiKey = env.LMSTUDIO_API_KEY;
  return {
    baseUrl: (flags["base-url"] ?? env.HARNESS_BASE_URL ?? configBaseUrl(env) ?? DEFAULT_BASE_URL).replace(
      /\/+$/,
      "",
    ),
    ...(apiKey ? { apiKey } : {}),
    dbPath: flags.db ?? statePath(env as NodeJS.ProcessEnv),
  };
}

export const EFFORTS = ["none", "minimal", "low", "medium", "high", "xhigh", "off", "on"] as const;
export type EffortFlag = (typeof EFFORTS)[number];

export function parseEffort(v: string | undefined): EffortFlag | undefined {
  if (v === undefined) return undefined;
  if ((EFFORTS as readonly string[]).includes(v)) return v as EffortFlag;
  throw new UsageError(`--effort: одно из ${EFFORTS.join(", ")}`);
}

export function parsePositiveInt(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new UsageError(`--${name}: нужно целое число ≥ 1`);
  return n;
}

export class UsageError extends Error {
  override name = "UsageError";
}

/** Куда CLI пишет: в тестах подменяется. */
export interface Io {
  out: (s: string) => void;
  err: (s: string) => void;
  /** Цвета и спецсимволы только для терминала. */
  tty: boolean;
}

export const processIo: Io = {
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
  tty: Boolean(process.stderr.isTTY),
};
