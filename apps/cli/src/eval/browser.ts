import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type { BrowserHost } from "@harness/browser";
import { BrowserBroker, browserOnlyServer, listenWebSocket } from "@harness/core";

/** apps/cli/{src,dist}/eval → apps/desktop */
const DESKTOP = resolve(fileURLToPath(new URL("../../../desktop", import.meta.url)));

export interface HiddenBrowser {
  host: BrowserHost;
  pid: number;
  stop(): Promise<void>;
}

/** Собран ли браузер: нужны Electron и apps/desktop/dist. Иначе — чего не хватает. */
export function browserMissing(): string | null {
  if (!existsSync(resolve(DESKTOP, "dist/main/hidden-browser.js")))
    return "нет apps/desktop/dist: pnpm build";
  try {
    return existsSync(electronPath()) ? null : "Electron не скачан: pnpm install";
  } catch {
    return "Electron не установлен: pnpm install";
  }
}

function electronPath(): string {
  return createRequire(resolve(DESKTOP, "package.json"))("electron") as string;
}

/**
 * Тот же браузер, что в приложении, но без окна (P5-02): отдельный процесс Electron на один прогон.
 * Весь его трафик идёт через `proxy` — в evals это тестовые сайты задачи, настоящей сети он не видит.
 */
export async function startHiddenBrowser(
  /** `flags` — ключи Chromium: в тестах ими задаётся, куда ведут имена. */
  o: { proxy?: string; timeoutMs?: number; flags?: string[] } = {},
): Promise<HiddenBrowser> {
  const missing = browserMissing();
  if (missing) throw new Error(`Браузер для проверки не запустить: ${missing}`);
  const broker = new BrowserBroker();
  const ticket = randomBytes(24).toString("base64url");
  const ws = await listenWebSocket(browserOnlyServer(broker), { ticket });
  const { ELECTRON_RUN_AS_NODE: _drop, ...env } = process.env;
  const data = mkdtempSync(join(tmpdir(), "harness-browser-"));
  const child = spawn(electronPath(), [resolve(DESKTOP, "dist/main/hidden-browser.js"), ...(o.flags ?? [])], {
    stdio: ["ignore", "ignore", "pipe"],
    env: {
      ...env,
      HARNESS_BROWSER_URL: `${ws.url}?ticket=${ticket}`,
      HARNESS_BROWSER_PROXY: o.proxy ?? "",
      HARNESS_BROWSER_DATA: data,
    },
  });
  let log = "";
  child.stderr.on("data", (d: Buffer) => {
    log = (log + d.toString("utf8")).slice(-2_000);
  });
  const stop = async () => {
    // канал закрыт — процесс выходит сам; не вышел за 3 с — останавливаем
    await ws.close();
    await exited(child, 3_000);
    rmSync(data, { recursive: true, force: true, maxRetries: 5 });
  };
  const until = Date.now() + (o.timeoutMs ?? 20_000);
  while (!broker.ready) {
    if (child.exitCode !== null || Date.now() > until) {
      await stop();
      throw new Error(`Браузер для проверки не запустился. ${log.trim()}`);
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  return { host: broker, pid: child.pid ?? 0, stop };
}

async function exited(child: ChildProcess, ms: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const gone = new Promise<void>((r) => child.once("exit", () => r()));
  const timer = setTimeout(() => child.kill("SIGKILL"), ms);
  await gone;
  clearTimeout(timer);
}
